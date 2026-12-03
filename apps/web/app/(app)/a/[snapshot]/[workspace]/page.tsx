import { notFound } from "next/navigation";
import { isWorkspaceId } from "../../../../../shell/nav";
import { WorkspaceView } from "../../../../../shell/workspaces";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ snapshot: string; workspace: string }> }) {
  const { snapshot, workspace } = await params;
  if (!isWorkspaceId(workspace)) notFound();
  return <WorkspaceView scope={{ kind: "analysis", id: snapshot }} workspace={workspace} snapshot={{ kind: "loading" }} />;
}
