import {
  copyTextToClipboard,
  describeVerificationFailure,
  formatPreviewDate,
  formatWalletAddress,
  getPreviewLanguageLabel,
  getSnippetCode,
  getWalletDisplay,
  isVerificationConfirmed,
  isVerificationPending,
  verificationStatusLabel,
} from "./snippet-preview";

describe("getSnippetCode", () => {
  it("returns the code when present", () => {
    expect(getSnippetCode({ id: "1", code: "const a = 1;" })).toBe(
      "const a = 1;",
    );
  });

  it("returns an empty string when code is missing or null", () => {
    expect(getSnippetCode({ id: "1" })).toBe("");
    expect(getSnippetCode({ id: "1", code: null })).toBe("");
    expect(getSnippetCode(undefined)).toBe("");
  });
});

describe("getPreviewLanguageLabel", () => {
  it("returns the friendly label for a known language", () => {
    expect(getPreviewLanguageLabel("typescript")).toBe("TypeScript");
  });

  it("returns Plain Text for an empty language", () => {
    expect(getPreviewLanguageLabel("")).toBe("Plain Text");
    expect(getPreviewLanguageLabel(null)).toBe("Plain Text");
  });

  it("returns a readable label for an unknown language", () => {
    expect(getPreviewLanguageLabel("brainfuck")).toBe("brainfuck");
  });
});

describe("wallet helpers", () => {
  const wallet = "G" + "A".repeat(55);

  it("formats a long address for display", () => {
    expect(formatWalletAddress(wallet)).toBe(
      `${wallet.slice(0, 6)}...${wallet.slice(-4)}`,
    );
  });

  it("returns short addresses unchanged", () => {
    expect(formatWalletAddress("GABC")).toBe("GABC");
  });

  it("returns null for a missing address", () => {
    expect(formatWalletAddress(null)).toBeNull();
    expect(formatWalletAddress("")).toBeNull();
  });

  it("returns both full and short display values", () => {
    expect(getWalletDisplay(wallet)).toEqual({
      short: `${wallet.slice(0, 6)}...${wallet.slice(-4)}`,
      full: wallet,
    });
  });

  it("returns null values for a missing wallet", () => {
    expect(getWalletDisplay(undefined)).toEqual({ short: null, full: null });
  });
});

describe("copyTextToClipboard", () => {
  const originalClipboard = navigator.clipboard;

  afterEach(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: originalClipboard,
    });
  });

  it("copies text with the Clipboard API", async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const result = await copyTextToClipboard("hello");

    expect(result).toEqual({ copied: true });
    expect(writeText).toHaveBeenCalledWith("hello");
  });

  it("reports a clear error when the clipboard rejects", async () => {
    const writeText = jest.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const result = await copyTextToClipboard("hello");

    expect(result.copied).toBe(false);
    expect(result.error).toMatch(/Could not copy the code/);
  });

  it("returns an error for empty text without touching the clipboard", async () => {
    const writeText = jest.fn();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const result = await copyTextToClipboard("");

    expect(result.copied).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe("verification helpers", () => {
  it("treats confirmed as confirmed and pending as pending", () => {
    expect(isVerificationConfirmed("confirmed")).toBe(true);
    expect(isVerificationConfirmed("pending")).toBe(false);
    expect(isVerificationPending("pending")).toBe(true);
    expect(isVerificationPending("retry_scheduled")).toBe(true);
    expect(isVerificationPending("confirmed")).toBe(false);
  });

  it("maps known failure reasons to readable text", () => {
    expect(describeVerificationFailure("failed", "operation_mismatch")).toMatch(
      /does not match this snippet/i,
    );
    expect(
      describeVerificationFailure("unverifiable", "horizon_unavailable"),
    ).toMatch(/temporarily unavailable/i);
  });

  it("returns null for non-failure statuses", () => {
    expect(
      describeVerificationFailure("confirmed", "operation_mismatch"),
    ).toBeNull();
  });

  it("returns a readable label for each status", () => {
    expect(verificationStatusLabel("confirmed")).toBe("Verified on-chain");
    expect(verificationStatusLabel("pending")).toBe("Verification pending");
    expect(verificationStatusLabel("failed")).toBe("Verification failed");
    expect(verificationStatusLabel("unverifiable")).toBe("Not verified");
    expect(verificationStatusLabel(undefined)).toBe("Verification unavailable");
  });
});

describe("formatPreviewDate", () => {
  it("formats a valid date", () => {
    const formatted = formatPreviewDate("2024-01-02T03:04:05.000Z");
    expect(formatted).not.toBe("Unknown date");
    expect(formatted.length).toBeGreaterThan(0);
  });

  it("returns Unknown date for empty or invalid values", () => {
    expect(formatPreviewDate(null)).toBe("Unknown date");
    expect(formatPreviewDate("")).toBe("Unknown date");
    expect(formatPreviewDate("not-a-date")).toBe("Unknown date");
  });
});
