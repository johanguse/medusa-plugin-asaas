import { isValidRemoteIp } from "../utils/remote-ip"

describe("isValidRemoteIp", () => {
  it("only accepts public addresses", () => {
    for (const ip of ["200.221.30.15", "172.15.0.1", "100.63.0.1", "2804:14c:65d1::1"]) {
      expect([ip, isValidRemoteIp(ip)]).toEqual([ip, true])
    }
    for (const ip of [
      "127.0.0.1",
      "10.0.0.4",
      "172.16.0.1",
      "172.31.255.1",
      "192.168.1.10",
      "169.254.1.1",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fd00::1",
      "fe80::1",
      "999.1.1.1",
      "not-an-ip",
      "",
      undefined,
    ]) {
      expect([ip, isValidRemoteIp(ip)]).toEqual([ip, false])
    }
  })
})
