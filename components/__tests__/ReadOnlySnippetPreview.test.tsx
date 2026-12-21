/**
 * @jest-environment jsdom
 */

import React from "react";
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import "@testing-library/jest-dom";
import { ReadOnlySnippetPreview } from "../ReadOnlySnippetPreview";
import type {
  SnippetPreviewData,
  VerificationStatusSnapshot,
} from "@/lib/snippet-preview";

const CODE = `function hello() {\n  return "world";\n}\n`;

const SNIPPET: SnippetPreviewData = {
  id: "snippet-1",
  title: "Hello World",
  description: "A tiny function",
  code: CODE,
  language: "typescript",
  owner_wallet_address: "G" + "A".repeat(55),
  created_at: "2024-01-02T03:04:05.000Z",
  visibility: "public",
};

const VERIFIED: VerificationStatusSnapshot = {
  status: "confirmed",
  failureReason: null,
  ledgerReference: 1234567,
  verificationTimestamp: "2024-02-02T00:00:00.000Z",
  lastCheckedAt: "2024-02-02T00:00:00.000Z",
};

const UNVERIFIED: VerificationStatusSnapshot = {
  status: "unverifiable",
  failureReason: "expected_operation_unestablished",
};

const FAILED: VerificationStatusSnapshot = {
  status: "failed",
  failureReason: "operation_mismatch",
};

const PENDING: VerificationStatusSnapshot = {
  status: "pending",
  failureReason: null,
};

function copyClipboardMock() {
  const writeText = jest.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

describe("ReadOnlySnippetPreview", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders code in a read-only block with the language label", () => {
    render(
      <ReadOnlySnippetPreview snippet={SNIPPET} verification={VERIFIED} />,
    );

    expect(screen.getByTestId("code-block")).toBeInTheDocument();
    expect(screen.getByTestId("language-label")).toHaveTextContent(
      "TypeScript",
    );
    expect(screen.getByTestId("code-block")).toHaveTextContent(
      'return "world";',
    );
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: /code/i }),
    ).not.toBeInTheDocument();
  });

  it("does not render a textarea or contenteditable code surface", () => {
    const { container } = render(<ReadOnlySnippetPreview snippet={SNIPPET} />);

    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector("[contenteditable]")).toBeNull();
  });

  it("shows the wallet address, a truncated display, and an explorer link", () => {
    render(
      <ReadOnlySnippetPreview snippet={SNIPPET} verification={VERIFIED} />,
    );

    const full = SNIPPET.owner_wallet_address as string;
    const link = screen.getByRole("link", {
      name: new RegExp(`Open ${full} in Stellar explorer`),
    });
    expect(link).toHaveAttribute(
      "href",
      `https://stellar-expert.com/account/${full}`,
    );
    expect(link).toHaveTextContent(`${full.slice(0, 6)}...${full.slice(-4)}`);
  });

  it("shows Unknown when the owner wallet is missing", () => {
    render(
      <ReadOnlySnippetPreview
        snippet={{ ...SNIPPET, owner_wallet_address: null }}
        verification={VERIFIED}
      />,
    );

    expect(screen.getByText("Unknown")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /Stellar explorer/i }),
    ).not.toBeInTheDocument();
  });

  it("copies the full original code and shows success feedback", async () => {
    const writeText = copyClipboardMock();

    render(
      <ReadOnlySnippetPreview snippet={SNIPPET} verification={VERIFIED} />,
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId("copy-code-button"));
    });

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(CODE));
    expect(screen.getByTestId("copy-success")).toHaveTextContent(
      "Copied to clipboard",
    );
    expect(screen.getByTestId("copy-code-button")).toHaveAttribute(
      "data-copy-state",
      "copied",
    );
  });

  it("shows an error and does not claim success when the clipboard fails", async () => {
    const writeText = jest.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    render(
      <ReadOnlySnippetPreview snippet={SNIPPET} verification={VERIFIED} />,
    );

    fireEvent.click(screen.getByTestId("copy-code-button"));

    await waitFor(() =>
      expect(screen.getByTestId("copy-error")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("copy-success")).not.toBeInTheDocument();
    expect(screen.getByTestId("copy-code-button")).toHaveAttribute(
      "data-copy-state",
      "error",
    );
  });

  it("disables the copy button when copyEnabled is false", () => {
    render(
      <ReadOnlySnippetPreview
        snippet={SNIPPET}
        verification={VERIFIED}
        copyEnabled={false}
      />,
    );

    expect(screen.getByTestId("copy-code-button")).toBeDisabled();
  });

  it("shows the verified on-chain status and ledger reference", () => {
    render(
      <ReadOnlySnippetPreview snippet={SNIPPET} verification={VERIFIED} />,
    );

    expect(screen.getByText("Verified on-chain")).toBeInTheDocument();
    expect(screen.getByText(/ledger 1234567/)).toBeInTheDocument();
  });

  it("shows the unverified state without claiming success", () => {
    render(
      <ReadOnlySnippetPreview snippet={SNIPPET} verification={UNVERIFIED} />,
    );

    expect(screen.getByText("Not verified")).toBeInTheDocument();
    expect(screen.queryByText("Verified on-chain")).not.toBeInTheDocument();
    expect(
      screen.getByText(/no trusted blockchain operation metadata/i),
    ).toBeInTheDocument();
  });

  it("shows the failed state with a specific reason", () => {
    render(<ReadOnlySnippetPreview snippet={SNIPPET} verification={FAILED} />);

    expect(screen.getByText("Verification failed")).toBeInTheDocument();
    expect(
      screen.getByText(/does not match this snippet/i),
    ).toBeInTheDocument();
  });

  it("shows a pending state while verification is in progress", () => {
    render(<ReadOnlySnippetPreview snippet={SNIPPET} verification={PENDING} />);

    expect(screen.getByText("Verification pending")).toBeInTheDocument();
  });

  it("shows an unavailable state when no verification record is passed", () => {
    render(<ReadOnlySnippetPreview snippet={SNIPPET} verification={null} />);

    expect(screen.getByText("Verification unavailable")).toBeInTheDocument();
  });

  it("shows empty state for an empty snippet and disables copying", async () => {
    const writeText = copyClipboardMock();

    render(
      <ReadOnlySnippetPreview
        snippet={{ ...SNIPPET, code: "" }}
        verification={VERIFIED}
      />,
    );

    expect(screen.getByText("No code to display.")).toBeInTheDocument();
    expect(screen.queryByTestId("code-block")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("copy-code-button"));

    await waitFor(() =>
      expect(screen.getByTestId("copy-error")).toBeInTheDocument(),
    );
    expect(writeText).not.toHaveBeenCalled();
  });

  it("handles missing metadata gracefully", () => {
    render(
      <ReadOnlySnippetPreview
        snippet={{
          id: "x",
          code: CODE,
          language: "",
          owner_wallet_address: null,
        }}
        verification={UNVERIFIED}
      />,
    );

    expect(screen.getByText("Untitled snippet")).toBeInTheDocument();
    expect(screen.getByTestId("language-label")).toHaveTextContent(
      "Plain Text",
    );
    expect(screen.getByText("Unknown")).toBeInTheDocument();
  });

  it("falls back to a readable label for an unknown language", () => {
    render(
      <ReadOnlySnippetPreview
        snippet={{ ...SNIPPET, language: "brainfuck" }}
        verification={VERIFIED}
      />,
    );

    expect(screen.getByTestId("language-label")).toHaveTextContent("brainfuck");
  });

  it("shows a loading placeholder when loading is true", () => {
    render(
      <ReadOnlySnippetPreview
        snippet={SNIPPET}
        loading
        verification={VERIFIED}
      />,
    );

    expect(screen.getByText(/Loading snippet preview/)).toBeInTheDocument();
    expect(screen.queryByTestId("code-block")).not.toBeInTheDocument();
  });

  it("shows an alert when the snippet is missing", () => {
    render(<ReadOnlySnippetPreview snippet={null} />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Snippet preview is unavailable.",
    );
  });

  it("collapses to a mobile-friendly layout with wrapping code lines", () => {
    const { container } = render(
      <ReadOnlySnippetPreview snippet={SNIPPET} verification={VERIFIED} />,
    );

    const block = screen.getByTestId("code-block");
    expect(block.getAttribute("data-line-count")).toBe("3");
    expect(block.querySelector(".whitespace-pre")).not.toBeNull();
    expect(block.querySelector(".break-all")).not.toBeNull();
    expect(container.querySelector(".overflow-auto")).not.toBeNull();
  });

  it("calls onCopied with the code length after a successful copy", async () => {
    copyClipboardMock();
    const onCopied = jest.fn();

    render(
      <ReadOnlySnippetPreview
        snippet={SNIPPET}
        verification={VERIFIED}
        onCopied={onCopied}
      />,
    );

    fireEvent.click(screen.getByTestId("copy-code-button"));

    await waitFor(() => expect(onCopied).toHaveBeenCalledWith(CODE.length));
  });

  it("passes the wallet to onWalletClick when the link is clicked", () => {
    const onWalletClick = jest.fn();
    render(
      <ReadOnlySnippetPreview
        snippet={SNIPPET}
        verification={VERIFIED}
        onWalletClick={onWalletClick}
      />,
    );

    fireEvent.click(screen.getByRole("link", { name: /Stellar explorer/i }));

    expect(onWalletClick).toHaveBeenCalledWith(SNIPPET.owner_wallet_address);
  });
});
