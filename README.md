# Workspace User Manager

A small web page that runs on your Mac to manage users in your Google Workspace:

- **Users**: search and filter, see why a user is suspended, unsuspend, delete one or many.
- **Create one**: create a single user on any of your domains.
- **Bulk create**: pick the domain, how many users, and a random wait between each one
  (you set the minimum and maximum seconds). Random names or your own list. Download a CSV with the passwords.
- **Change domain**: move users' main email to another domain, with a preview, a checkbox per user,
  a random wait between each change, and a typed confirmation. The admin account is always skipped.

## Optional: show all your domains

To list every domain in the domain pickers, add this scope next to the existing one in
Admin console > Security > API controls > Domain-wide delegation (client ID `111625257283253700990`):

```
https://www.googleapis.com/auth/admin.directory.user,https://www.googleapis.com/auth/admin.directory.domain.readonly
```

Without it, the app only offers the `domain` from config.json (plus any listed in `extraDomains`).

## One-time setup (about 5 minutes)

1. **Enable the Admin SDK API** in your Google Cloud project `YOUR_PROJECT_ID`:
   open https://console.cloud.google.com/apis/library/admin.googleapis.com?project=YOUR_PROJECT_ID
   and click **Enable**.
2. **Make a new service account key** (the old one was pasted in a chat, so treat it as leaked):
   - Go to https://console.cloud.google.com/iam-admin/serviceaccounts?project=YOUR_PROJECT_ID
   - Click the service account you created, open the **Keys** tab.
   - Delete the old key `dd85a9bf...`, then **Add key > Create new key > JSON**. A file downloads.
3. **Put the key in this folder**: move the downloaded JSON file into this
   `workspace-user-manager` folder and rename it to `service-account.json`.
   Never share or email this file.
4. **Install Node.js** if you don't have it: https://nodejs.org (pick the LTS version).
   To check, open Terminal and type `node -v`.

Domain-wide delegation for client ID `111625257283253700990` with scope
`https://www.googleapis.com/auth/admin.directory.user` should already be set up.
A new key does not change the client ID, so you don't need to redo it.

## Start the app

Double-click **start.command**. The first time, macOS may block it: right-click
it, choose **Open**, then **Open** again. A Terminal window opens, installs what
it needs the first time, and your browser opens http://localhost:3000.

Or from Terminal:

```
cd path/to/workspace-user-manager
npm install
cp config.example.json config.json   # first time only
npm start
```

Then open http://localhost:3000. To stop the app, close the Terminal window
(or press Ctrl+C in it).

## Settings (config.json)

| Setting | Meaning |
|---|---|
| `keyFile` | Path to the service account JSON key (default `./service-account.json`) |
| `adminEmail` | The Workspace admin the app acts as (`admin@your-domain.com`) |
| `domain` | Domain added to new users' emails (`your-domain.com`) |
| `port` | Local port (default 3000) |
| `extraDomains` | Optional list of extra domains to offer if the domain list can't be read, e.g. `["other.com"]` |

## Safety

- The app only listens on your own computer (localhost), so others on your network can't open it.
- Deleting asks you to type the user's email to confirm. It refuses to delete the admin account it acts as.
- Google keeps deleted users restorable from the Admin console for about 20 days.

## Common errors

| Error | Fix |
|---|---|
| `unauthorized_client` | Domain-wide delegation is missing, or the client ID or scope doesn't match exactly. Check Admin console > Security > API controls > Domain-wide delegation. |
| `Admin SDK API has not been used in project...` | Do setup step 1 and wait a minute. |
| `Not Authorized to access this resource/api` | `adminEmail` is not a super admin (or a user admin). |
| `invalid_grant` | The key was deleted or the Mac's clock is wrong. Make a new key. |
| `Entity already exists` | That email is taken. |
