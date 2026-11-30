// ============================================================
// "Change your temporary password" flag for logins the super admin
// creates (Cuentas y consumo → Crear cuenta de cliente).
//
// It used to live only in `user_metadata`, which the user can edit from
// the browser. Since the security hardening it is also written to
// `app_metadata` (service role only) and read from there first; logins
// created before that keep only the user_metadata flag and keep their
// old behaviour (the wizard offers the step, nothing forces it).
// Pure, so the client and the server read it the same way.
// ============================================================

interface MetadataCarrier {
  app_metadata?: Record<string, unknown> | null
  user_metadata?: Record<string, unknown> | null
}

export interface PasswordChangeFlag {
  /** Show the wizard's password step. */
  required: boolean
  /** Set by the server (app_metadata): the dashboard keeps sending the owner
   *  to the wizard until the password is changed. */
  enforced: boolean
}

export function passwordChangeFlag(user: MetadataCarrier | null | undefined): PasswordChangeFlag {
  const app = user?.app_metadata?.must_change_password
  if (typeof app === 'boolean') return { required: app, enforced: app }
  return { required: user?.user_metadata?.must_change_password === true, enforced: false }
}
