import { userTable } from "#schema"

export const userPublicColumns = {
  id: userTable.id,
  tenantId: userTable.tenantId,
  entraObjectId: userTable.entraObjectId,
  idpUserId: userTable.idpUserId,
  email: userTable.email,
  displayName: userTable.displayName,
  authSource: userTable.authSource,
  isOwner: userTable.isOwner,
  mustChangePassword: userTable.mustChangePassword,
  enabled: userTable.enabled,
  suspendedAt: userTable.suspendedAt,
  suspendedBy: userTable.suspendedBy,
  lastLoginAt: userTable.lastLoginAt,
  createdAt: userTable.createdAt,
  updatedAt: userTable.updatedAt,
}
