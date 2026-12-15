# Summerbase for JavaScript

JavaScript packages for [Summerbase](https://summerbase.com). To send costs from your server, start with [Sending costs from your code](https://summerbase.com/docs/cost-tracking/custom).

| Package                             | Description                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------ |
| [`summerbase`](packages/summerbase) | The Summerbase SDK for Node.js and other server runtimes. This first version sends events. |

## Contributing

```sh
npm install
npm run check   # Biome and TypeScript
npm test        # unit tests
npm run build
```

Each package's README says how to run its end-to-end test, if it has one.

A pull request that changes a package also adds a changeset, a short file in `.changeset/` that becomes its changelog entry. `npx changeset` writes one. Each package's changes are in its `CHANGELOG.md`.
