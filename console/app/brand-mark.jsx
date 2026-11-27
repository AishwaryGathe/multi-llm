import Image from "next/image";
import mark from "./icon.png";

export default function BrandMark({ size = 36 }) {
  return <Image src={mark} alt="" width={size} height={size} unoptimized className="multi-llm-mark" />;
}
