import { redirect } from "next/navigation";
import Dashboard from "./dashboard";
import Usage from "./usage";
import Products from "./products/list";
import { CreateProject } from "./controls";
export const dynamic = "force-dynamic";
export default async function Overview({ searchParams }) {
  const { project, view } = await searchParams;
  if (view === "docs") redirect("/api-doc");
  if (typeof project === "string" && project)
    redirect("/products/" + encodeURIComponent(project));
  return (
    <Dashboard
      section="Overview"
      title="Inference overview"
      description="Request activity, provider traffic, and products in this workspace."
      action={<CreateProject />}
    >
      <Usage />
      <Products overview />
    </Dashboard>
  );
}
