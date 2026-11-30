import type { Metadata } from "next";
import { CreatorHome } from "./creator-home";

export const metadata: Metadata = {
  title: "Ebook Creator Studio | YourPDF",
  description: "Create, design, and export ebooks in the YourPDF Creator Studio.",
};

export default function CreatorPage() {
  return <CreatorHome />;
}
