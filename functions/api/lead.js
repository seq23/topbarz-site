import { handleLead, reply } from "../_lib/lead.js";

export const onRequestPost = ({ request, env }) => handleLead(request, env);

// Any other method (a crawler's GET, a probe) is refused and sends nothing anywhere.
export const onRequest = () => reply(405, { ok: false, error: "method_not_allowed" }, { allow: "POST" });
