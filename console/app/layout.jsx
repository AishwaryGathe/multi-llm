import "@fontsource-variable/dm-sans";
import "@fontsource/ibm-plex-mono/400.css";
import "./style.css";
export const metadata = {
  title: { default: "Infero", template: "%s | Infero" },
  description: "Infero routes AI requests across providers from a single API.",
  applicationName: "Infero",
};
export default function Layout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
