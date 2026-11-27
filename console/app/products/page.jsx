import Dashboard from "../dashboard";
import Products from "./list";
import { CreateProject } from "../controls";
export const dynamic = "force-dynamic";
export const metadata = { title: "Products" };
export default function Page() {
  return (
    <Dashboard
      section="Products"
      title="Products"
      description="Manage the projects connected to your Infero API."
      action={<CreateProject />}
    >
      <Products />
    </Dashboard>
  );
}
