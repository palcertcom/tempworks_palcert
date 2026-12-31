import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { ActivationLinkIssuer } from '../users/users.controller';
import type { Actor } from './access';
import { R2Writes } from './write-routes';

// GET /users/:id/activation-link stores a new activation token. In AO-1 the
// legacy service reads through a read-only client, so the token is written
// here, by the qualified writer, under the same locks and checks as a resend.
@Injectable()
export class AoActivationLink implements ActivationLinkIssuer {
  constructor(
    private readonly writes: R2Writes,
    private readonly modules: ModuleRef,
  ) {}

  issue(caller: Actor, userId: string) {
    return this.writes.recovery({ kind: 'link', u: caller, target: userId }, this.modules) as Promise<{ url: string }>;
  }
}
