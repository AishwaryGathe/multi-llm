import { modelDiscoveryResponse } from "../../../lib/model-discovery";

export function GET(request) {
  return modelDiscoveryResponse(request);
}
