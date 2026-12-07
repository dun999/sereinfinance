import type { Metadata } from "next";
import "./app.css";

export const metadata: Metadata = {
  title: "Serein App",
  description: "Deposit, draw yield-backed credit, trade, and recover with yield. Devnet build.",
};

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return children;
}
