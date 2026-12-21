# Contributing to Twine

Start with the [two-window trial](docs/PILOT.md). A reproducible setup failure is a useful first contribution. Search [existing issues](https://github.com/hemanthkunta/Twine/issues) before opening a new one.

## Help with a change

- Pick one small problem, such as a confusing login instruction or keyboard navigation in the chat list. Describe how to reproduce it and what you expected.
- Fork the repository and branch from the version you tested. Keep unrelated formatting and generated files out of the change.
- For browser code run `npm --prefix client run test:ci` after installing dependencies. For text changes check links and follow the instructions from a fresh directory.
- In the pull request include the original problem, the fix, checks you ran and any remaining limitations. Use fictional examples. Keep credentials, private conversations and security details out of public reports.

## Maintainer review

Run from a checkout with GitHub CLI authenticated and Node.js installed. The command reads public issue data and prints aggregate results locally.

```sh
gh issue list --repo hemanthkunta/Twine --state all --limit 1000 --json title,body,author,updatedAt | node scripts/pilot-report.mjs
```

The report uses the latest updated pilot issue per GitHub login and skips the owner and identifiable bots. A repeated trial counts once, in the repeated category. Ambiguous reports need review. If the export limit is reached, results may be incomplete.

Review each report before citing it. Exclude collaborators testing their own work, automated runs and duplicates. Record the date range and link to public evidence with permission. These are self-reported trials, not verified active users. Track real deployments separately through voluntary reports of the use case, duration and whether the project is still used. Never request customer data.

### Invitation draft

Would you try Twine’s local chat demo and tell us where you get stuck? You can use two browser windows and fictional messages. We’d especially like to hear whether replies appear immediately and survive a refresh. Feedback is optional. [Start here](docs/PILOT.md).
