import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import TransactionDetail from "./TransactionDetail";
import type { BridgeTransaction } from "../types";

const submitted = new Date("2024-03-01T10:00:00Z").toISOString();
const confirmed = new Date("2024-03-01T10:05:00Z").toISOString();

const tx: BridgeTransaction = {
  id: "tx1",
  txHash: "fullhash1234567890",
  bridge: "Allbridge",
  asset: "USDC",
  amount: 500,
  sourceChain: "Stellar",
  destinationChain: "Ethereum",
  senderAddress: "GSENDERADDRESSLONGENOUGH1234567890",
  recipientAddress: "0xRECIPIENTADDRESSLONGENOUGH1234567890",
  status: "completed",
  fee: 0.5,
  timestamp: submitted,
  confirmedAt: confirmed,
  stellarTxHash: "stellarhash123",
  ethereumTxHash: null,
  blockNumber: 42,
};

describe("TransactionDetail", () => {
  it("displays source and destination chains", () => {
    render(<TransactionDetail transaction={tx} onClose={vi.fn()} />);
    expect(screen.getByText("Stellar")).toBeInTheDocument();
    expect(screen.getByText("Ethereum")).toBeInTheDocument();
  });

  it("displays the submitted and confirmed lifecycle timestamps", () => {
    render(<TransactionDetail transaction={tx} onClose={vi.fn()} />);
    expect(screen.getByText(new Date(submitted).toLocaleString())).toBeInTheDocument();
    expect(screen.getByText(new Date(confirmed).toLocaleString())).toBeInTheDocument();
  });

  it("omits the Confirmed row when confirmedAt is null", () => {
    render(<TransactionDetail transaction={{ ...tx, confirmedAt: null }} onClose={vi.fn()} />);
    expect(screen.queryByText("Confirmed")).not.toBeInTheDocument();
  });

  it("shows a Stellar explorer link only when stellarTxHash is present", () => {
    render(<TransactionDetail transaction={tx} onClose={vi.fn()} />);
    expect(screen.getByRole("link", { name: /View on Stellar Expert/ })).toHaveAttribute(
      "href",
      "https://stellar.expert/explorer/public/tx/stellarhash123"
    );
    expect(screen.queryByRole("link", { name: /View on Etherscan/ })).not.toBeInTheDocument();
  });

  it("calls onClose when the close button or backdrop is clicked", () => {
    const onClose = vi.fn();
    render(<TransactionDetail transaction={tx} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
