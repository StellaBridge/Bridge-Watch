import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import TransactionRow from "./TransactionRow";
import type { BridgeTransaction } from "../types";

const tx: BridgeTransaction = {
  id: "tx1",
  txHash: "abcdefghijklmnopqrstuvwxyz0123456789",
  bridge: "Allbridge",
  asset: "USDC",
  amount: 1250.5,
  sourceChain: "Stellar",
  destinationChain: "Ethereum",
  senderAddress: "GSENDERADDRESS1234567890",
  recipientAddress: "0xRECIPIENTADDRESS1234567890",
  status: "completed",
  fee: 1.2,
  timestamp: new Date().toISOString(),
  confirmedAt: null,
  stellarTxHash: null,
  ethereumTxHash: null,
  blockNumber: null,
};

function renderRow(overrides: Partial<BridgeTransaction> = {}, onSelect = vi.fn()) {
  return render(
    <table>
      <tbody>
        <TransactionRow transaction={{ ...tx, ...overrides }} onSelect={onSelect} />
      </tbody>
    </table>
  );
}

describe("TransactionRow", () => {
  it("renders a truncated hash alongside a copy button", () => {
    renderRow();
    expect(screen.getByText("abcdef...456789")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy transaction hash" })).toBeInTheDocument();
  });

  it("renders a status pill matching the transaction status", () => {
    renderRow({ status: "failed" });
    expect(screen.getByText("Failed")).toBeInTheDocument();
  });

  it("calls onSelect with the transaction when the row is clicked", () => {
    const onSelect = vi.fn();
    const { container } = renderRow({}, onSelect);
    fireEvent.click(container.querySelector("tr")!);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "tx1" }));
  });
});
