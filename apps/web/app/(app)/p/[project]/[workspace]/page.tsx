import { notFound } from "next/navigation";
import { isWorkspaceId } from "../../../../../shell/nav";
import { WorkspaceView } from "../../../../../shell/workspaces";

export default async function Page({ params }: { params: Promise<{ project: string; workspace: string }> }) {
  const { project, workspace } = await params;
  if (!isWorkspaceId(workspace)) notFound();
  let id: string;
  try {
    id = decodeURIComponent(project);
  } catch {
    notFound();
  }
  return <WorkspaceView scope={{ kind: "project", id }} workspace={workspace} snapshot={{ kind: "none" }} />;
}
