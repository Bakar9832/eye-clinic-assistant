import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, Length, Matches, ValidateNested } from 'class-validator';
import { Requires, can } from '../auth/permissions.js';
import { Clock } from '../clock.js';
import { CareItemKind } from '../generated/prisma/client.js';
import { isUuid } from '../outcomes/own-exam.js';
import { httpError } from '../http/http-error.js';
import { CurrentStaff, StaffGuard, type StaffActor } from '../staff/staff.guard.js';
import { CarePlansService, MAX_DIRECTIONS, MAX_ITEMS, MIN_ITEMS, type CarePlanWithItems } from './care-plans.service.js';

const CODE = /^[A-Z][A-Z0-9_]{1,49}$/;

class PlanLineDto {
  @Matches(CODE, { message: 'itemCode must be a care item code like LUBRICATING_DROPS_PF' }) itemCode!: string;
  /** Leave out to use the item's default directions. */
  @IsOptional() @IsString() @Length(1, MAX_DIRECTIONS) directions?: string;
}

class PlanDto {
  @IsArray()
  @ArrayMinSize(MIN_ITEMS)
  @ArrayMaxSize(MAX_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => PlanLineDto)
  items!: PlanLineDto[];
}

class NewCareItemDto {
  @Matches(CODE, { message: 'code must be capital letters, digits and _, e.g. LUBRICATING_DROPS_PF' }) code!: string;
  @IsString() @Length(1, 120) name!: string;
  @IsIn(Object.values(CareItemKind)) kind!: CareItemKind;
  @IsString() @Length(1, MAX_DIRECTIONS) defaultDirections!: string;
}

class CareItemChangeDto {
  @IsOptional() @IsString() @Length(1, 120) name?: string;
  @IsOptional() @IsIn(Object.values(CareItemKind)) kind?: CareItemKind;
  @IsOptional() @IsString() @Length(1, MAX_DIRECTIONS) defaultDirections?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}

/**
 * Care plans, for staff. The doctor who did the exam reads and writes its plan; the
 * front desk and admins get its status only (a separate route whose answer has no item
 * fields at all). Admins keep the clinic's list of care items.
 */
@Controller('staff')
@UseGuards(StaffGuard)
export class CarePlansController {
  constructor(
    private readonly carePlans: CarePlansService,
    private readonly clock: Clock,
  ) {}

  /** The items a doctor can pick, and the quick starts. The admin also sees retired ones. */
  @Get('care-items')
  @Requires('careplan.write', 'careitem.manage')
  catalogue(@CurrentStaff() staff: StaffActor) {
    return this.carePlans.catalogue(can(staff.role, 'careitem.manage'));
  }

  @Post('care-items')
  @Requires('careitem.manage')
  @HttpCode(HttpStatus.CREATED)
  async createItem(@CurrentStaff() admin: StaffActor, @Body() body: NewCareItemDto) {
    return itemView(await this.carePlans.createItem(admin, body));
  }

  @Patch('care-items/:code')
  @Requires('careitem.manage')
  async updateItem(@CurrentStaff() admin: StaffActor, @Param('code') code: string, @Body() body: CareItemChangeDto) {
    if (!CODE.test(code)) throw httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', `No care item ${code}.`);
    return itemView(await this.carePlans.updateItem(admin, code, body));
  }

  /** The doctor's own exam: its plan in full, or null. */
  @Get('appointments/:id/care-plan')
  @Requires('careplan.write')
  async read(@CurrentStaff() doctor: StaffActor, @Param('id') id: string) {
    const { hasOutcome, plan, editableUntil, editable } = await this.carePlans.forDoctor(doctor, id, this.clock.now());
    return { hasOutcome, plan: plan ? planView(plan) : null, editableUntil: editableUntil?.toISOString() ?? null, editable };
  }

  @Put('appointments/:id/care-plan')
  @Requires('careplan.write')
  async save(@CurrentStaff() doctor: StaffActor, @Param('id') id: string, @Body() body: PlanDto) {
    return planView(await this.carePlans.saveDraft(doctor, id, body.items, this.clock.now()));
  }

  @Post('appointments/:id/care-plan/send')
  @Requires('careplan.write')
  @HttpCode(HttpStatus.OK)
  async send(@CurrentStaff() doctor: StaffActor, @Param('id') id: string) {
    return planView(await this.carePlans.send(doctor, id, this.clock.now()));
  }

  @Post('appointments/:id/care-plan/correct')
  @Requires('careplan.write')
  @HttpCode(HttpStatus.OK)
  async correct(@CurrentStaff() doctor: StaffActor, @Param('id') id: string, @Body() body: PlanDto) {
    return planView(await this.carePlans.correct(doctor, id, body.items, this.clock.now()));
  }

  /** The patient's private link, for one without email. The front desk, or the plan's own doctor. */
  @Post('appointments/:id/care-plan/link')
  @Requires('careplan.share_link')
  @HttpCode(HttpStatus.OK)
  shareLink(@CurrentStaff() staff: StaffActor, @Param('id') id: string) {
    return this.carePlans.shareLink(staff, id);
  }

  /** Sent? Opened? For the front desk, admins and doctors. Never the contents. */
  @Get('appointments/:id/care-plan/status')
  @Requires('careplan.view_status')
  status(@Param('id') id: string) {
    if (!isUuid(id)) throw httpError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Appointment not found.');
    return this.carePlans.status(id);
  }
}

function itemView(i: { code: string; name: string; kind: CareItemKind; defaultDirections: string; active: boolean }) {
  return { code: i.code, name: i.name, kind: i.kind, defaultDirections: i.defaultDirections, active: i.active };
}

/** The doctor's own plan: each item's name and directions as saved. */
function planView(p: CarePlanWithItems) {
  return {
    status: p.status,
    version: p.version,
    firstSentAt: p.firstSentAt?.toISOString() ?? null,
    sentAt: p.sentAt?.toISOString() ?? null,
    firstOpenedAt: p.firstOpenedAt?.toISOString() ?? null,
    locked: p.lockedAt !== null,
    items: p.items.map((i) => ({ position: i.position, itemCode: i.careItem.code, name: i.name, directions: i.directions })),
  };
}
