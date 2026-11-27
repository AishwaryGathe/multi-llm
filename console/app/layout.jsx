import "@fontsource-variable/dm-sans";
import "@fontsource/ibm-plex-mono/400.css";
import "./style.css";
export const metadata = {
  title: { default: "Multi-LLM", template: "%s | Multi-LLM" },
  description: "Multi-LLM routes AI requests across providers from a single API.",
  applicationName: "Multi-LLM",
};
export default function Layout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
