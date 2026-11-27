"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

export default function LiveRefresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 10000);
    return () => clearInterval(timer);
  }, [router]);
  return <span className="period">Updates every 10 seconds</span>;
}
