# soulseekd backup — the AWS side (CloudShell as an admin)

One IAM user, one bucket prefix, one lifecycle rule. The host side is `deploy/server-backup.sh`;
the job itself is `/usr/local/bin/soulseekd-backup` (installed by that script).

Replace `<bucket>` with the private bucket that already holds the host's other backups.
**Never paste a secret key into chat.** The `create-access-key` output is shown once; copy
it straight into the password manager and into `/etc/soulseekd-backup/env` on the server.

## 1. IAM user + prefix-scoped policy

```bash
BUCKET=<bucket>
POLICY='{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListPrefix",
      "Effect": "Allow",
      "Action": ["s3:ListBucket"],
      "Resource": "arn:aws:s3:::<bucket>",
      "Condition": { "StringLike": { "s3:prefix": ["soulseekd/*"] } }
    },
    {
      "Sid": "ObjectRW",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::<bucket>/soulseekd/*"
    }
  ]
}'

aws iam create-user --user-name soulseekd-backup
aws iam put-user-policy --user-name soulseekd-backup \
  --policy-name soulseekd-backup --policy-document "$POLICY"
aws iam create-access-key --user-name soulseekd-backup
```

Record the **key ID** in the host's private AWS state document; the secret never goes there.

## 2. Lifecycle rule — append, never replace

`put-bucket-lifecycle-configuration` replaces every rule on the bucket. Fetch the whole
config, append the new rule, push it back.

```bash
aws s3api get-bucket-lifecycle-configuration --bucket "$BUCKET" > /tmp/lifecycle.json
jq '.Rules | length' /tmp/lifecycle.json

RULE='{
  "ID": "expire-soulseekd",
  "Filter": { "Prefix": "soulseekd/" },
  "Status": "Enabled",
  "Expiration": { "Days": 90 },
  "NoncurrentVersionExpiration": { "NoncurrentDays": 30 }
}'

jq --argjson rule "$RULE" '.Rules += [$rule]' /tmp/lifecycle.json > /tmp/lifecycle.new.json
jq '.Rules | length' /tmp/lifecycle.new.json   # previous count + 1

# `get` returns TransitionDefaultMinimumObjectSize, a read-only field that `put` rejects.
# Do not combine Expiration.Days with ExpiredObjectDeleteMarker: S3 rejects that as MalformedXML.
jq 'del(.TransitionDefaultMinimumObjectSize)' /tmp/lifecycle.new.json > /tmp/lifecycle.put.json

aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" \
  --lifecycle-configuration file:///tmp/lifecycle.put.json
aws s3api get-bucket-lifecycle-configuration --bucket "$BUCKET" | jq -r '.Rules[].ID'
```

## 3. Env file on the server (root, 0600)

```bash
sudo install -d -m 700 /etc/soulseekd-backup
sudo install -m 600 ~/soulseekd/soulseekd-backup.env.example /etc/soulseekd-backup/env
sudoedit /etc/soulseekd-backup/env
```

Fill:

```dotenv
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
AWS_DEFAULT_REGION=...
BACKUP_BUCKET=<bucket>
DSS_DATA_DIR=...
MIN_BACKUP_BYTES=100000
```

`DSS_DATA_DIR` is the host folder mounted at `/data` in the compose file.

Then, from the development machine:

```bash
just deploy-server-backup
```

That enables the six-hourly timer, runs one backup immediately, and prints the unit status.

## 4. Verify the first upload

```bash
aws s3 ls "s3://$BUCKET/soulseekd/" | tail
aws s3api head-object --bucket "$BUCKET" \
  --key "$(aws s3 ls "s3://$BUCKET/soulseekd/" | tail -1 | awk '{print $2}')app.db" \
  --query ContentLength --output text
```

The object must be the size the script reported (a snapshot is megabytes, not 0), and
`manifest.json` must carry the same `sha256`, schema version and counts.

## 5. Restore drill (once, before trusting the timer)

```bash
STAMP=<stamp>
aws s3 cp "s3://$BUCKET/soulseekd/$STAMP/app.db" /tmp/drill/app.db
sqlite3 /tmp/drill/app.db 'PRAGMA integrity_check; select count(*) from releases; select count(*) from tracks;'
docker run --rm -u 1000:1000 -v /tmp/drill:/data soulseekd:local-<sha> status --data-dir /data
docker run --rm -u 1000:1000 -v /tmp/drill:/data soulseekd:local-<sha> doctor --data-dir /data
```

Counts must match the live `darksoulseekd status`; `doctor` must be 5/5. Only then does the
backup count as proven. The `password` file is deliberately not in the dump — after a real
restore on a fresh host, `--bootstrap-admin` creates admin/admin and the app forces a new
account.
