import { notFound } from "next/navigation";
import { sampleSnapshot } from "../../../../shell/sample-fixture";
import { isWorkspaceId, WORKSPACES } from "../../../../shell/nav";
import { WorkspaceView } from "../../../../shell/workspaces";

export const dynamicParams = false;
export function generateStaticParams() {
  return WORKSPACES.map((w) => ({ workspace: w.id }));
}

export default async function Page({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  if (!isWorkspaceId(workspace)) notFound();
  return <WorkspaceView scope={{ kind: "sample" }} workspace={workspace} snapshot={sampleSnapshot} />;
}
