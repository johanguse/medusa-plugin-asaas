const IPV4_REGEX =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/
const PRIVATE_IPV4_REGEX =
  /^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/
const IPV6_REGEX = /^[0-9a-fA-F:]+$/
const PRIVATE_IPV6_REGEX = /^(?:::1?$|f[cd]|fe[89ab])/i

/** Whether `ip` is a public address, i.e. can be a payer's and not a server's or a proxy's. */
export function isValidRemoteIp(ip?: string | null): ip is string {
  if (!ip || typeof ip !== "string") return false
  const trimmed = ip.trim()
  if (IPV4_REGEX.test(trimmed)) {
    return !PRIVATE_IPV4_REGEX.test(trimmed)
  }
  return trimmed.includes(":") && IPV6_REGEX.test(trimmed) && !PRIVATE_IPV6_REGEX.test(trimmed)
}
