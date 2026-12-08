import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { AiAgentGuard } from "@/components/ai-agent-guard";

export default async function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await auth();

  if (session) {
    redirect("/");
  }

  return (
    <>
      <AiAgentGuard />
      {children}
    </>
  );
}