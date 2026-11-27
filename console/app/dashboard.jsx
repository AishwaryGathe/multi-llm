import Link from "next/link";
import BrandMark from "./brand-mark";
import {
  Folder,
  BookOpen,
  LogOut,
  ShieldCheck,
  LayoutDashboard,
  MessageSquare,
  ListChecks,
  Settings2,
  ChevronRight,
} from "lucide-react";
export default function Dashboard({
  section,
  title,
  description,
  action,
  parent,
  children,
}) {
  return (
    <div className="shell">
      <aside>
        <Link href="/" className="brand">
          <BrandMark />
          <span>Multi-LLM</span>
        </Link>
        <small>WORKSPACE</small>
        <nav>
          <Link className={section === "Overview" ? "active" : ""} href="/">
            <LayoutDashboard />
            Overview
          </Link>
          <Link
            className={section === "Products" ? "active" : ""}
            href="/products"
          >
            <Folder />
            Products
          </Link>
          <Link className={section === "Chat" ? "active" : ""} href="/chat">
            <MessageSquare />
            Chat
          </Link>
          <Link
            className={section === "Audit log" ? "active" : ""}
            href="/audit"
          >
            <ListChecks />
            Audit log
          </Link>
          <Link
            className={section === "Documentation" ? "active" : ""}
            href="/api-doc"
          >
            <BookOpen />
            API documentation
          </Link>
          <Link
            href="/providers"
            className={section === "Providers" ? "active" : ""}
          >
            <Settings2 />
            Providers
          </Link>
        </nav>
        <div className="workspace-account">
          <span><ShieldCheck size={16} aria-hidden="true" /> Workspace admin</span>
          <form method="post" action="/auth/logout">
            <button type="submit"><LogOut size={16} aria-hidden="true" /> Sign out</button>
          </form>
        </div>
      </aside>
      <main>
        <header>
          Multi-LLM <ChevronRight size={13} />{" "}
          {parent && (
            <>
              <Link href="/products">Products</Link>
              <ChevronRight size={13} />
            </>
          )}
          <b>{parent ? title : section}</b>
        </header>
        <article className={section === "Chat" ? "chat-page" : undefined}>
          {title && (
            <div className="headline">
              <div>
                <h1>{title}</h1>
                <p>{description}</p>
              </div>
              {action}
            </div>
          )}
          {children}
        </article>
      </main>
    </div>
  );
}
