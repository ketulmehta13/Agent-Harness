import { redirect } from "next/navigation";

// The public landing page is Phase 10; until then / goes to the dashboard.
export default function Home() {
  redirect("/runs");
}
