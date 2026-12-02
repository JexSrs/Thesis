import {SetMetadata} from '@nestjs/common';

export const IS_PUBLIC = 'isPublic';

/** A route the admin token does not guard: the bridge's own routes (they check its credentials) and `/healthz`. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
