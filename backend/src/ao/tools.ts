import { archiveLock, purgeArchive } from './archive';
import { review, fileChoices, requests, visitTypes, cycles } from './choices';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Header,
  Param,
  Post,
  HttpCode,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { IsObject } from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Actor, AoAccess, Tx, actor } from './access';
import {
  agency,
  admins,
  hr,
  Fields,
  configure,
  catalog,
  exact,
  preference,
  person,
  schedulePolicy,
  str,
} from './options';
import { expiry, procurement, contracts, linkFile, reopen, retention, setCategory } from './operations';
import { inbox, appointment, appointments, reminder, handleReminder } from './agenda';
import { csv } from './csv';
class Command {
  @IsObject() data: Fields;
}
type Route = [
  write: boolean,
  permission: string | null,
  roles: string[] | undefined,
  run: (tx: Tx, u: Actor, d: Fields) => Promise<unknown>,
];
// Every operation has its own input allowlist. The tenant, actor, grants and
// ownership chain are obtained from the verified session and the transaction.
const routes = new Map<string, Route>([
  [
    'settings',
    [
      false,
      'settings:update',
      admins,
      async (tx, u, d) => {
        exact(d, 'kind subject');
        const kind = str(d.kind);
        if (!['EXPIRY', 'RETENTION', 'AGENCY', 'CALENDAR'].includes(kind)) throw new BadRequestException();
        return preference(tx, u, kind, d.subject ? str(d.subject) : '*');
      },
    ],
  ],
  ['review', [false, 'settings:update', admins, review]],
  ['files', [false, 'documents:update', hr, fileChoices]],
  ['requests', [false, 'documents:update', hr, requests]],
  ['cycles', [false, 'workflow:update', hr, cycles]],
  ['types', [false, 'applicants:update', undefined, visitTypes]],
  ['configure', [true, 'settings:update', admins, configure]],
  [
    'catalog',
    [
      false,
      'employees:read',
      undefined,
      (tx, u, d) => {
        exact(d, '');
        return catalog(tx, u);
      },
    ],
  ],
  ['assign', [true, 'employees:update', hr, setCategory]],
  [
    'category',
    [
      false,
      'employees:read',
      hr,
      async (tx, u, d) => {
        exact(d, 'employee');
        const id = str(d.employee);
        await person(tx, u, 'EMPLOYEE', id);
        return preference(tx, u, 'CATEGORY', id);
      },
    ],
  ],
  ['policy', [false, 'settings:update', admins, schedulePolicy]],
  ['procurement', [true, 'documents:update', hr, procurement]],
  [
    'contracts',
    [
      false,
      'documents:read',
      hr,
      async (tx, u, d) => {
        exact(d, 'employee');
        return contracts(tx, u, str(d.employee));
      },
    ],
  ],
  [
    'link',
    [
      true,
      'documents:update',
      hr,
      async (tx, u, d) => {
        await actor(tx, u, 'documents:read');
        return linkFile(tx, u, d);
      },
    ],
  ],
  [
    'hold',
    [
      true,
      'documents:update',
      admins,
      async (tx, u, d) => {
        await actor(tx, u, 'documents:read');
        return retention(tx, u, d, true);
      },
    ],
  ],
  ['purge-archive', [true, 'documents:delete', admins, purgeArchive]],
  ['expiry', [false, 'documents:read', hr, expiry]],
  ['retention', [false, 'documents:read', hr, (tx, u, d) => retention(tx, u, d, false)]],
  ['reopen', [true, 'workflow:update', hr, reopen]],
  ['schedule', [true, null, undefined, reminder]],
  ['respond', [true, null, undefined, handleReminder]],
  [
    'inbox',
    [
      false,
      null,
      undefined,
      (tx, u, d) => {
        exact(d, '');
        return inbox(tx, u);
      },
    ],
  ],
  ['appointment', [true, 'applicants:update', undefined, appointment]],
  [
    'visits',
    [
      false,
      'applicants:read',
      undefined,
      (tx, u, d) => {
        exact(d, 'applicant');
        return appointments(tx, u, str(d.applicant));
      },
    ],
  ],
  ['preview', [false, 'finance:bulk-create', undefined, (tx, u, d) => csv(tx, u, d, false)]],
  ['confirm', [true, 'finance:bulk-create', undefined, (tx, u, d) => csv(tx, u, d, true)]],
]);
@Controller('company-tools')
export class ToolsRoutes {
  constructor(private readonly access: AoAccess) {}
  @Post(':action')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async run(@CurrentUser() u: Actor, @Param('action') action: string, @Body() body: Command) {
    if (agency(u) && action !== 'visits') throw new ForbiddenException();
    const route = routes.get(action);
    if (!route) throw new NotFoundException();
    const [write, permission, roles, execute] = route;
    if (roles && !roles.includes(u.role)) throw new ForbiddenException();
    const archive = ['hold','purge-archive'].includes(action) || (action==='configure' && body.data?.kind==='RETENTION');
    try {
      return await this.access.run(
        u,
        write,
        permission,
        async (tx) => {
          if (archive) await archiveLock(tx,u);
          return execute(tx, u, body.data);
        },
        roles,
        archive || ['confirm', 'preview'].includes(action) ? 'ReadCommitted' : 'Serializable',
      );
    } catch (e) {
      if (['P2002', 'P2034'].includes(e?.code) || ['23505', '40001'].includes(e?.meta?.code))
        throw new ConflictException();
      throw e;
    }
  }
}
