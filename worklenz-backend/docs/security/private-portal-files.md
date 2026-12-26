# Private Client Portal files

Payment proofs, request and ticket attachments, chat files and documents sent through the Client Portal are private. The app checks who is asking and then returns a signed link that expires: after 1 minute for clients, after 1 hour for staff. Logos, avatars and service images stay public.

The plain address of a private file must not open it. Who enforces that depends on `STORAGE_PROVIDER`:

| Storage | What to do |
|---|---|
| `local` | Nothing. The backend refuses the plain address, also for project files and exports. nginx passes on only the folders with public pictures. |
| `s3`, bucket not public | Nothing. |
| `s3`, bucket publicly readable | Add the rule below. |
| `s3` behind a CDN | Block the paths below at the CDN too. The bucket sees the CDN, not the visitor. |
| `azure` | Azure sets public access for a whole container, not per folder. Private files stay readable by address while the container is public. |

## Rule for a publicly readable bucket

**Deploy the backend first, then add the rule.** Older versions give out plain addresses, which stop opening once the rule is active. When rolling back, remove the rule first.

Add this statement to the existing bucket policy and replace `YOUR_BUCKET`:

```json
{
  "Sid": "PrivatePortalFiles",
  "Effect": "Deny",
  "Principal": { "AWS": ["*"] },
  "Action": ["s3:GetObject"],
  "Resource": [
    "arn:aws:s3:::YOUR_BUCKET/*/client-portal/request-attachments/*",
    "arn:aws:s3:::YOUR_BUCKET/*/client-portal/ticket-attachments/*",
    "arn:aws:s3:::YOUR_BUCKET/*/client-portal/chat-files/*",
    "arn:aws:s3:::YOUR_BUCKET/*/client-portal/documents/*",
    "arn:aws:s3:::YOUR_BUCKET/*/client-portal/payment-proofs/*",
    "arn:aws:s3:::YOUR_BUCKET/*/client-portal/general/*"
  ],
  "Condition": { "StringEquals": { "aws:principaltype": ["Anonymous"] } }
}
```

It refuses visitors without a signature and leaves signed links working. It was tested on MinIO, not on AWS.

To check it, open the plain address of a payment proof in a private browser window. It must be refused, and the proof must still open from the invoice in the app.

**Task and comment attachments are not covered.** The app still opens them by their plain address. With `local` storage they therefore do not open through the nginx configuration in this repository.

The list of private folders is in `worklenz-backend/src/shared/private-portal-files.ts`. Keep the two in step.
