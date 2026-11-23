import type { Metadata } from "next";
import { ProjectsPage } from "../../../shell/pages";

export const metadata: Metadata = { title: "Projects" };
export default function Page() {
  return <ProjectsPage />;
}
