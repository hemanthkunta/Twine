# Try Twine with two browser sessions

Test a round trip and see whether the chat survives a refresh. No invitation, phone number or personal conversation is needed for this local exercise.

## Run a fresh copy

Use Git, Node.js 24 and npm on a trusted machine. Keep the development servers off the public internet. Do not connect production storage or copy a production environment file.

```sh
git clone --single-branch --branch hemanth/twine-isc-notice https://github.com/hemanthkunta/Twine.git twine-pilot
cd twine-pilot
npm install
npm --prefix backend install
npm --prefix client install
npm run dev
```

Wait for the [health endpoint](http://localhost:4000/api/health) to respond. Open [Twine](http://localhost:3000) in a normal window and a private window. Two ordinary tabs can share a login.

1. Sign in locally as **alice** in the first window and **bob** in the private window. Both seeded accounts use `password123` in this disposable environment.
2. As Alice, find Bob and send a made-up message such as “Blue kite”. Check whether Bob sees it without refreshing.
3. Reply as Bob. Confirm Alice sees the reply, then reload Alice’s window and check the conversation again.
4. Stop the servers with Ctrl+C. To test repeat use, run `npm run dev` in the same folder on a different day and repeat with a new message.

If the page fails, check ports 3000 and 4000 and the first terminal error. If login fails, check that the backend started in development mode with demo users enabled. Never enable demo users on a live service.

## Share feedback if you want to

[Report a trial on GitHub](https://github.com/hemanthkunta/Twine/issues/new?title=%5BTwine%20pilot%5D%20Local%20trial&body=Leave%20exactly%20one%20result%20line%20and%20delete%20the%20other%20two.%0AResult%3A%20blocked%0AResult%3A%20completed%0AResult%3A%20repeated%0A%0ACompleted%20means%20send%2C%20reply%20and%20reload%20all%20passed.%20Repeated%20means%20you%20completed%20the%20trial%20on%20two%20separate%20days.%20Update%20your%20original%20report%20if%20possible.%0A%0ABrowser%20and%20OS%20(optional)%3A%0AWhat%20worked%20or%20where%20did%20you%20stop%3F%0AWhat%20would%20make%20you%20use%20Twine%20again%3F%0A%0APublic%20report.%20Remove%20personal%20data%2C%20transcripts%2C%20credentials%20and%20private%20logs.%20Do%20not%20post%20security%20issues%20here.). Read the public draft before posting. Leave one result line. A failed setup is useful feedback too. Update your original issue after a second visit. No public report is required to use Twine.

Keep messages, credentials, phone numbers, private logs and security findings out of public issues. This trial adds no tracking. [Contributor guide](../CONTRIBUTING.md)
