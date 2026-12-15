// `npm run preview:setup` only: @forge/bridge refuses to load outside Jira,
// so the local preview gives it a stand-in that answers nothing. Must be the
// first import in index.js. In a production build (what Jira loads) the
// condition is false and this file does nothing.
if (process.env.NODE_ENV === 'development' && process.env.REACT_APP_PREVIEW === 'setup' && !globalThis.__bridge) {
  globalThis.__bridge = { callBridge: () => Promise.reject(new Error('Not in Jira: this is the local preview.')) };
}
