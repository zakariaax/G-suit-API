# Workspace User Manager

A small web page that runs on your Mac to manage users in your Google Workspace:

- **Users**: search and filter, see why a user is suspended, unsuspend, delete one or many.
- **Create one**: create a single user on any of your domains.
- **Bulk create**: pick the domain, how many users, and a random wait between each one
  (you set the minimum and maximum seconds). Random names or your own list. Download a CSV with the passwords.
- **Change domain**: move users' main email to another domain, with a preview, a checkbox per user,
  a random wait between each change, and a typed confirmation. The admin account is always skipped.
- **History**: every user created from the app, with passwords (saved in `history.json`).
- **Admin accounts**: add several Google Workspaces (one admin account each, e.g. `admin@company-a.com`
  and `admin@company-b.com`), each with the shared key or its own uploaded JSON key, test them, and switch
  between them with the **Workspace** menu at the top right. Every tab works on the chosen one.
- **Manage user** (the **Manage** button on the Users tab): name, job title, phone, recovery email and
  phone, org unit, reset password, suspend or unsuspend, make or remove super admin, force a password
  change, change the main email, aliases, sign out everywhere, backup codes, turn off 2-step verification, delete.
- **Setup guide**: step-by-step setup inside the app, with a **Check my setup** button that tests
  the key, the Admin SDK API and each scope.

## Scopes (domain-wide delegation)

In Admin console > Security > API controls > Domain-wide delegation, the entry for client ID
`YOUR_CLIENT_ID` can hold this whole line:

```
https://www.googleapis.com/auth/admin.directory.user,https://www.googleapis.com/auth/admin.directory.domain.readonly,https://www.googleapis.com/auth/admin.directory.orgunit.readonly,https://www.googleapis.com/auth/admin.directory.user.security
```

| Scope | Needed? | For |
|---|---|---|
| `admin.directory.user` | Required | Everything about users, aliases, admin role |
| `admin.directory.domain.readonly` | Optional | All your domains in the domain pickers (else config.json `domain` + `extraDomains`) |
| `admin.directory.orgunit.readonly` | Optional | Org unit picker in Manage account (else you type the path) |
| `admin.directory.user.security` | Optional | Sign out everywhere, backup codes, turn off 2-step verification |

## One-time setup (about 5 minutes)

1. **Enable the Admin SDK API** in your Google Cloud project `YOUR_PROJECT_ID`:
   open https://console.cloud.google.com/apis/library/admin.googleapis.com?project=YOUR_PROJECT_ID
   and click **Enable**.
2. **Make a new service account key** (never share it):
   - Go to https://console.cloud.google.com/iam-admin/serviceaccounts?project=YOUR_PROJECT_ID
   - Click the service account you created, open the **Keys** tab.
   - Delete any old key you no longer use, then **Add key > Create new key > JSON**. A file downloads.
3. **Put the key in this folder**: move the downloaded JSON file into this
   `workspace-user-manager` folder and rename it to `service-account.json`.
   Never share or email this file.
4. **Install Node.js** if you don't have it: https://nodejs.org (pick the LTS version).
   To check, open Terminal and type `node -v`.

Domain-wide delegation for client ID `YOUR_CLIENT_ID` with scope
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

## Where things are saved

| File | What |
|---|---|
| `accounts.json` | Your admin accounts (made by the Admin accounts tab). On first start it is filled from `config.json`. |
| `keys/` | JSON keys uploaded in the Admin accounts tab. Keep private. |
| `service-account.json` | The shared key, usable by every admin account. Keep private. |
| `history.json` | Every user created, with passwords. Keep private. |

## Settings (config.json)

Only `port` is still read every time. The other values are used once, to make the first admin account.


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
