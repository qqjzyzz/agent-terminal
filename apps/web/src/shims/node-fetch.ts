/** Browser shim for packages that dynamic-import `node-fetch` (e.g. @segment/analytics-node). */
const fetchImpl = globalThis.fetch.bind(globalThis) as typeof fetch
export default fetchImpl
export const Headers = globalThis.Headers
export const Request = globalThis.Request
export const Response = globalThis.Response
