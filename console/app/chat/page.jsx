import Dashboard from "../dashboard";
import Conversation from "./conversation";

export const metadata = { title: "Chat" };
export const maxDuration = 200;

export default function Page() {
  return (
    <Dashboard section="Chat">
      <Conversation />
    </Dashboard>
  );
}
