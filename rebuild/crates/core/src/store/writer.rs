use std::panic::{AssertUnwindSafe, catch_unwind};
use std::thread::{self, JoinHandle};

use rusqlite::Connection;
use tokio::sync::{mpsc, oneshot};

type Request = Box<dyn FnOnce(&mut Connection) + Send>;

/// Requests waiting for the writer beyond this make callers wait instead of growing memory.
const QUEUE: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum WriterError {
    #[error("the store writer has stopped")]
    Stopped,
    #[error("a store write panicked: {0}")]
    Panicked(String),
}

/// The one thread that writes to `SQLite`. Every write, `handle` included, is a closure run here in order.
#[derive(Debug, Clone)]
pub struct Writer {
    requests: mpsc::Sender<Request>,
}

impl Writer {
    /// Starts the writer thread. It stops once every `Writer` clone is dropped and the queue is drained.
    pub fn spawn(mut conn: Connection) -> std::io::Result<(Self, JoinHandle<()>)> {
        let (requests, mut queue) = mpsc::channel::<Request>(QUEUE);
        let thread = thread::Builder::new()
            .name("store-writer".into())
            .spawn(move || {
                while let Some(request) = queue.blocking_recv() {
                    request(&mut conn);
                }
            })?;
        Ok((Self { requests }, thread))
    }

    /// Runs `write` on the writer thread. A panic inside it is caught and returned; a transaction it had open
    /// rolls back as it unwinds, and the writer keeps serving.
    pub async fn call<T, F>(&self, write: F) -> Result<T, WriterError>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> T + Send + 'static,
    {
        let (reply, result) = oneshot::channel();
        let request: Request = Box::new(move |conn| {
            let outcome = catch_unwind(AssertUnwindSafe(|| write(conn)))
                .map_err(|panic| panic_message(&*panic));
            // The caller may have stopped waiting; the write happened either way.
            drop(reply.send(outcome));
        });
        self.requests
            .send(request)
            .await
            .map_err(|_| WriterError::Stopped)?;
        result
            .await
            .map_err(|_| WriterError::Stopped)?
            .map_err(WriterError::Panicked)
    }
}

fn panic_message(panic: &(dyn std::any::Any + Send)) -> String {
    panic
        .downcast_ref::<&str>()
        .map(|message| (*message).to_owned())
        .or_else(|| panic.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "non-string panic".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::open_in_memory;

    #[tokio::test]
    async fn a_panicking_write_rolls_back_and_the_writer_keeps_going() {
        let (writer, _thread) = Writer::spawn(open_in_memory().unwrap()).unwrap();

        let result = writer
            .call(|conn| {
                let tx = conn.transaction().unwrap();
                tx.execute("INSERT INTO settings (key, value) VALUES ('k', 'v')", [])
                    .unwrap();
                panic!("bad decision");
            })
            .await;
        assert_eq!(result, Err(WriterError::Panicked("bad decision".into())));

        let rows: i64 = writer
            .call(|conn| conn.query_row("SELECT count(*) FROM settings", [], |row| row.get(0)))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(rows, 0);
    }
}
