# Private Client Portal files

Payment proofs, request and ticket attachments, chat files and documents sent through the Client Portal are private. The app checks who is asking and then returns a signed link that expires: after 1 minute for clients, after 1 hour for staff. Logos, avatars and service images stay public.

Attachments of tasks, task comments and project updates work the same way. Their links last 12 hours, so a page that stays open keeps working.

The plain address of a private file must not open it. Who enforces that depends on `STORAGE_PROVIDER`:

| Storage | What to do |
|---|---|
| `local` | Nothing. The backend refuses the plain address, also for project files, attachments and exports. nginx passes on only the folders with public pictures. |
| `s3`, bucket not public | Nothing. |
| `s3`, bucket publicly readable | Change the bucket policy as below. |
| `s3` behind a CDN | Protect the paths below at the CDN too, see "Behind a CDN". The bucket sees the CDN, not the visitor. |
| `azure` | Azure sets public access for a whole container, not per folder. Private files stay readable by address while the container is public. |

Whatever the storage, deploy the backend and the staff app together. An older staff app can't open payment proofs on `local` storage. With `local` storage behind the nginx of this repository, also deploy `nginx/conf.d/worklenz.conf` and reload nginx (`docker compose exec nginx nginx -s reload`), or the links under `/storage-dl/` don't reach the backend.

## Before you deploy: comment files on `azure` or `local`

Skip this with `s3`. Task comment files used to go to the S3 bucket whatever `STORAGE_PROVIDER` said. The app now reads and writes them in the configured storage and does not look in S3 any more.

1. Before the deploy, copy them from the bucket to the configured storage with the same keys: `secure/<team>/<project>/<task>/<comment>/<file>` (`test-server/` or `local-server/` outside production).
2. After the last old backend has stopped, copy once more, for files added in between. Do not overwrite existing files.
3. When rolling back, copy the new comment files the other way first: the old version only looks for them in S3. Check that the bucket does not let everyone read `secure/`.

Files added while creating a task had the same problem until pull request #1318. Coming from an older version, include `secure/<team>/<project>/<file>` in steps 1 and 2. Do not copy these back in step 3.

If the bucket was private and the Azure container is public, these files become readable by address. Keep them out of a public container: Azure cannot make a part of a container private, and avatars and logos need a public one.

## Policy for a publicly readable bucket

**Deploy the backend and the staff app together, then change the policy.** Older versions give out plain addresses, which stop opening once it is active. When rolling back, first restore the old policy and undo any change made at a CDN, then check that a plain address opens. That makes the private files readable by address again.

In the bucket policy, find the statement that lets everyone read (`"Principal": "*"`, `s3:GetObject`). If its `Resource` is the whole bucket, replace it with this `NotResource`, using your bucket's name:

```json
{
  "Sid": "PublicReadExceptPrivatePortalFiles",
  "Effect": "Allow",
  "Principal": { "AWS": ["*"] },
  "Action": ["s3:GetObject"],
  "NotResource": [
    "arn:aws:s3:::YOUR_BUCKET/*/client-portal/request-attachments/*",
    "arn:aws:s3:::YOUR_BUCKET/*/client-portal/ticket-attachments/*",
    "arn:aws:s3:::YOUR_BUCKET/*/client-portal/chat-files/*",
    "arn:aws:s3:::YOUR_BUCKET/*/client-portal/documents/*",
    "arn:aws:s3:::YOUR_BUCKET/*/client-portal/payment-proofs/*",
    "arn:aws:s3:::YOUR_BUCKET/*/client-portal/general/*",
    "arn:aws:s3:::YOUR_BUCKET/*/projects/*/files/*",
    "arn:aws:s3:::YOUR_BUCKET/*/projects/*/task-exports/*",
    "arn:aws:s3:::YOUR_BUCKET/*/organizations/*/audit-log-exports/*",
    "arn:aws:s3:::YOUR_BUCKET/secure/*"
  ]
}
```

The last four are project files, exports and attachments, which the app also opens only through signed links. Production keeps attachments under `secure/`; use `test-server/` on a test server and `local-server/` in development. Public pictures are in other folders, such as `avatars/secure/`.

If the statement lists only certain folders, such as avatars, keep it as it is: `NotResource` would open up everything else. Just remove any private folder from its list.

Private files are then readable only by identities that have their own permission, such as the one the app signs links with. Make sure of three things:

- No other statement in the policy lets everyone read the whole bucket or any of the private folders above.
- Files are not made public through ACLs.
- The app's own AWS user or role has `s3:GetObject` on the bucket.

Do not use a rule that only denies anonymous visitors: anyone with an AWS account could still read the files. The rule was tested on MinIO with the Client Portal folders only, not with `secure/`, and not on AWS.

To check it, open the plain address of one file from each private folder above in a private browser window. Each must be refused. The same files must still open in the app.

## Behind a CDN

Use HTTPS for the public address: a signed link opens the file for anyone who sees it.

With `S3_ENDPOINT` set, signed links use the same host as `S3_PUBLIC_URL` (or `S3_URL`). If that host is the CDN, blocking the private paths there would also block the signed links. Instead, make the CDN pass requests for these paths to the storage with the full query string and the original host, over HTTPS, without adding credentials of its own and without caching. The storage then checks each signature, and refuses plain addresses once its policy is changed.

Do not change the host or path of `S3_PUBLIC_URL` or `S3_URL` to get around this: stored addresses start with it, and older files would no longer get a signed link. Changing only `http` to `https` is safe.

Without `S3_ENDPOINT`, signed links go straight to AWS, so the paths can be blocked at the CDN. In every case, also clear private files the CDN has already cached. This was not tested with a CDN.

## Known limits

**Proofs sent before this version.** A client could then send a file from a public folder, such as an avatar, through the API as a payment proof. The portal itself never did. Such a proof stays readable by its plain address until it is uploaded again.

**Project update attachments with an unexpected address.** The browser used to be able to save any file's address with a message. Such an attachment is still listed, but does not open.

**An attachment link works for anyone who has it** until it expires, also after that person lost access to the project.

**Office files are previewed by Google.** The preview of a Word, Excel or PowerPoint file in the staff app gives its link to the Google Docs viewer, for attachments as for project files. Google can read the file until the link expires.

The list of private folders is in `worklenz-backend/src/shared/private-portal-files.ts`. Keep the two in step.
