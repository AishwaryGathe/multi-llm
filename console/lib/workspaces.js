export const defaultWorkspaceId = "00000000-0000-4000-8000-000000000001";
export const builtInPrincipalId = "admin";

export async function workspaceRole(db, workspaceId, principalId) {
  const { rows: [membership] } = await db.query(
    "SELECT role FROM workspace_memberships WHERE workspace_id=$1 AND principal_id=$2",
    [workspaceId, principalId],
  );
  return membership?.role;
}

export async function removeWorkspaceMember(db, workspaceId, principalId, targetPrincipalId) {
  const { rowCount } = await db.query(
    `DELETE FROM workspace_memberships WHERE workspace_id=$1 AND principal_id=$3
     AND EXISTS (SELECT 1 FROM workspace_memberships
       WHERE workspace_id=$1 AND principal_id=$2 AND role='owner')`,
    [workspaceId, principalId, targetPrincipalId],
  );
  return rowCount === 1;
}
