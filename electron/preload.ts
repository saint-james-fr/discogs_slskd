import { contextBridge } from "electron";

// Nothing is exposed yet. The renderer is the same web app a browser loads, and it talks to the API over
// localhost like it always has. A bridge appears here only when the shell has something the web cannot do.
contextBridge.exposeInMainWorld("darksoulseek", { platform: process.platform });
