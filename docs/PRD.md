# Problem Statement
There is no 2-factor authenticator app which works across mobile (android/iOS) and PC (windows/linux/mac). Authy used to have a Mac app but that has been discontinued. 2fac codes being restricted to mobile only has two limitations:
1. Additional friction - you need to find your phone when you login 
2. Risk - if your phone is lost or breaks you lose 2fac access, just when you need it the most. 

# Proposed solution
We want to build a 2-factor authentication app which supports the following:
1. Works across mobile (android/iOS) and PC (windows/linux/mac). 
2. Can run on multiple devices at the same time.
3. Easy sync. When I add/delete an account on one device, it should be easy to sync it to all devices. 
4. It should be easy to install the app on a new device and bulk sync all configured accounts from a different device 

## Non-functional technical requirements:
1. The app(s) should run standalone, there should be no dependency on a central server. 2-fac keys or secrets should not leave the device unless a user manually migrates or triggers a sync
2. Deleting the app on a device should clean up all secrets on it. 
3. Auto-syncing of accounts may require some sort of central server. Build a secure design which ensures that the server has zero visibility on account names, types, user id's or secret keys. One potential solution to explore could be a secret passphrase which encrypts all credentials before uploading them 

# User journeys
## Adding a new account
1. On mobile, the user opens the app and scans the QR code from the service they're adding. If they cannot scan the QR, they can fallback to a form where they add the account name and manually enter the key
2. On desktop, they directly get dropped into the form. 
3. Once the account is added, they can set a display name. They also see the generated code and a visual countdown timer till next refresh. 
4. Once they're done, they hit Add and the account gets added. 

## Listing all accounts
1. User opens the app, they see a grid of all their added accounts
2. For popular services like Gmail, Outlook, Github, Insta, fb etc. attempt to show an icon of the service and pick a grid color which matches the logo color. 
3. The account id and display name are shown below the logo
4. User clicks the account and can see the generated code and a visual indicator (say a progress bar) showing the countdown timer to next refresh

## Export credentials
1. User starts the export account flow (potential entry points could be a hamburger menu or similar). 
2. They are asked to enter a passphrase to secure the credential file
3. A credential file is generated with all configured accounts and encrypted with the passphrase. The file format can be something standard (like a zip of a json) which supports encryption. This is preferable to rolling your own encryption scheme unless we determine that's more secure. 
4. The user gets a button to download the file to their device. 

## Import accounts
1. User starts the import accounts flow and selects a file
2. They are prompted for the passphrase 
3. If the passphrase is correct, the file is decrypted, if not they get an error and can retry or cancel to exit the flow
4. When importing accounts, existing accounts if any are *not* overwritten
5. If a user tries to import an account which already exists, they are prompted to either overwrite or keep both. If they keep both, the second account is suffixed with (2) (third with (3) and so on) so it's visually clearer

## Delete account
1. User can delete an account through the hamburger menu. This should prompt for double-confirmation. 

## Auto-sync
1. Out of scope for MVP. Build an architecture that makes it easy 