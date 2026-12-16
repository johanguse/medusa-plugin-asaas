import {
  isValidCnpj,
  isValidCpf,
  isValidCpfCnpj,
  maskCpfCnpj,
  normalizeCpfCnpj,
  stripCpfCnpj,
} from "../utils/cpf-cnpj"

describe("cpf-cnpj utilities", () => {
  describe("stripCpfCnpj", () => {
    it("removes punctuation and whitespace", () => {
      expect(stripCpfCnpj("123.456.789-09")).toBe("12345678909")
      expect(stripCpfCnpj("11.222.333/0001-81")).toBe("11222333000181")
      expect(stripCpfCnpj("  24971563792  ")).toBe("24971563792")
    })
  })

  describe("CPF validation", () => {
    it("accepts valid CPFs (formatted and digits-only)", () => {
      expect(isValidCpf("24971563792")).toBe(true)
      expect(isValidCpf("249.715.637-92")).toBe(true)
      expect(isValidCpf("52998224725")).toBe(true)
      expect(isValidCpfCnpj("529.982.247-25")).toBe(true)
    })

    it("rejects repeated digits, wrong lengths, and bad check digits", () => {
      expect(isValidCpf("00000000000")).toBe(false)
      expect(isValidCpf("11111111111")).toBe(false)
      expect(isValidCpf("24971563790")).toBe(false)
      expect(isValidCpf("123456789")).toBe(false)
      expect(isValidCpf("")).toBe(false)
    })
  })

  describe("CNPJ validation", () => {
    it("accepts valid CNPJs (formatted and digits-only)", () => {
      expect(isValidCnpj("11222333000181")).toBe(true)
      expect(isValidCnpj("11.222.333/0001-81")).toBe(true)
      expect(isValidCpfCnpj("11.222.333/0001-81")).toBe(true)
    })

    it("accepts the alphanumeric CNPJs issued since July 2026", () => {
      // The example in the Receita Federal's specification
      expect(isValidCnpj("12.ABC.345/01DE-35")).toBe(true)
      expect(isValidCnpj("12abc34501de35")).toBe(true)
      expect(normalizeCpfCnpj("12.abc.345/01de-35")).toBe("12ABC34501DE35")
      expect(maskCpfCnpj("12.ABC.345/01DE-35")).toBe("**.***.***/****-35")

      expect(isValidCnpj("12.ABC.345/01DE-36")).toBe(false)
      expect(isValidCnpj("12.ABD.345/01DE-35")).toBe(false)
      // The check digits are always numeric, and CPFs never have letters
      expect(isValidCnpj("12ABC34501DEA5")).toBe(false)
      expect(isValidCpf("2497156379A")).toBe(false)
    })

    it("rejects repeated digits, wrong lengths, and bad check digits", () => {
      expect(isValidCnpj("00000000000000")).toBe(false)
      expect(isValidCnpj("11222333000182")).toBe(false)
      expect(isValidCnpj("1122233300018")).toBe(false)
    })
  })

  describe("normalizeCpfCnpj", () => {
    it("returns the document without punctuation for valid CPF/CNPJ and null otherwise", () => {
      expect(normalizeCpfCnpj("249.715.637-92")).toBe("24971563792")
      expect(normalizeCpfCnpj("11.222.333/0001-81")).toBe("11222333000181")
      expect(normalizeCpfCnpj("000.000.000-00")).toBeNull()
      expect(normalizeCpfCnpj(undefined)).toBeNull()
      expect(normalizeCpfCnpj(null)).toBeNull()
    })
  })

  describe("maskCpfCnpj", () => {
    it("masks CPF and CNPJ preserving only last 2 digits", () => {
      expect(maskCpfCnpj("249.715.637-92")).toBe("***.***.***-92")
      expect(maskCpfCnpj("11.222.333/0001-81")).toBe("**.***.***/****-81")
      expect(maskCpfCnpj("")).toBe("[EMPTY]")
      expect(maskCpfCnpj("123")).toBe("[REDACTED]")
    })
  })
})
