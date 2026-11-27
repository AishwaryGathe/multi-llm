import { modelDiscoveryResponse } from "../../../../lib/model-discovery";

export async function GET(request, { params }) {
  const { id } = await params;
  return modelDiscoveryResponse(request, id.join("/"));
}
