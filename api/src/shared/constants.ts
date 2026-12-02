/**
 * The one organization this API serves. The full Curify API holds many and takes a bridge's organization from its
 * row; here every bridge belongs to this one. The bridge keeps it from the claim and sends it back on its socket
 * (`x-organization-id`), which only has to be present.
 */
export const ORGANIZATION_ID = '00000000-0000-4000-8000-000000000001';

/**
 * The user every user-facing request acts as: the holder of `ADMIN_TOKEN`. Signed file links carry its id
 * (`user_id`), as the full API's carry the id of the member who opened the file.
 */
export const ADMIN_USER_ID = 'admin';
