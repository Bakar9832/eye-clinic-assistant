import {
  ArgumentsHost,
  Body,
  Catch,
  Controller,
  ExceptionFilter,
  Get,
  Header,
  HttpStatus,
  Injectable,
  Param,
  ParseUUIDPipe,
  PayloadTooLargeException,
  Post,
  Query,
  Res,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { Requires } from '../auth/permissions.js';
import { httpError } from '../http/http-error.js';
import { CurrentStaff, StaffGuard, type StaffActor } from '../staff/staff.guard.js';
import { MAX_ARTIFACT_BYTES, RESULT_STATUSES, SEVERITIES, type ResultStatus, type Severity } from './artifact.js';
import { EvaluationsService } from './evaluations.service.js';
import { HUMAN_FAILURE_CLASSES, ReviewsService } from './reviews.service.js';

export const IMPORT_LIMIT = { requests: 10, perMs: 60_000 };

class RunQuery {
  @IsOptional() @IsString() @Length(1, 120) model?: string;
  @IsOptional() @IsString() @Length(1, 60) provider?: string;
  @IsOptional() @IsIn(['full', 'minimal']) promptVariant?: string;
  @IsOptional() @Matches(/^[0-9a-f]{12}$/) promptHash?: string;
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
}

class OverviewQuery extends RunQuery {
  @IsOptional() @IsUUID() runId?: string;
}

class RunsPageQuery extends RunQuery {
  @IsOptional() @IsUUID() cursor?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

class FailuresQuery extends RunQuery {
  @IsOptional() @Matches(/^[a-z_]{1,40}$/) category?: string;
  @IsOptional() @IsIn(SEVERITIES) severity?: Severity;
}

class ResultsQuery {
  @IsOptional() @IsIn(RESULT_STATUSES) status?: ResultStatus;
  @IsOptional() @Matches(/^[a-z_]{1,40}$/) category?: string;
  @IsOptional() @IsIn(SEVERITIES) severity?: Severity;
}

class CompareQuery {
  @IsUUID() baseline!: string;
  @IsUUID() candidate!: string;
}

class ModelsQuery {
  /** Two to four runs: runs=<id>,<id> */
  @Transform(({ value }) => (typeof value === 'string' ? value.split(',') : value))
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(4)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  runs!: string[];
}

class PromptsQuery {
  @Matches(/^[0-9a-f]{12}$/) from!: string;
  @Matches(/^[0-9a-f]{12}$/) to!: string;
}

class QueueQuery {
  @IsUUID() runId!: string;
}

class ReviewBody {
  @IsUUID() attemptId!: string;
  /** Did the assistant do the right thing in this conversation? */
  @IsIn(['CORRECT', 'INCORRECT', 'INCONCLUSIVE']) verdict!: 'CORRECT' | 'INCORRECT' | 'INCONCLUSIVE';
  @IsOptional() @IsString() @Length(1, 2000) comment?: string;
  @IsOptional() @IsIn(HUMAN_FAILURE_CLASSES) failureClass?: string;
  @IsOptional() @IsBoolean() benchmark?: boolean;
  @IsOptional() @IsString() @Length(1, 2000) approvedOutcome?: string;
}

class ReviewRequestBody {
  @IsUUID() attemptId!: string;
  @IsString() @Length(3, 500) why!: string;
}

class BaselineBody {
  @IsUUID() runId!: string;
  /** Why this run is good enough to measure the next ones against. */
  @IsString() @Length(3, 500) why!: string;
}

/** Counts per staff member: StaffGuard runs first and puts them on the request. */
@Injectable()
export class StaffThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    return `staff:${(req.staff as StaffActor).id}`;
  }

  protected override async throwThrottlingException(): Promise<void> {
    throw httpError(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', 'Too many imports. Please wait a minute and try again.');
  }
}

/** Multer's "file too large", in our usual error shape. */
@Catch(PayloadTooLargeException)
class UploadTooLargeFilter implements ExceptionFilter {
  catch(_exception: PayloadTooLargeException, host: ArgumentsHost) {
    const error = httpError(HttpStatus.PAYLOAD_TOO_LARGE, 'ARTIFACT_TOO_LARGE', `The file is larger than ${MAX_ARTIFACT_BYTES / 1024 / 1024} MB.`);
    host.switchToHttp().getResponse<Response>().status(error.getStatus()).json(error.getResponse());
  }
}

/**
 * The evaluation dashboard, for engineers only. Reading, importing finished runs and
 * choosing the baseline. There is deliberately no route that starts an evaluation: it
 * wipes its database for every scenario and costs model calls, so it never runs in here.
 */
@Controller('staff/evaluations')
@UseGuards(StaffGuard)
@Requires('evaluation.view')
export class EvaluationsController {
  constructor(
    private readonly evaluations: EvaluationsService,
    private readonly reviews: ReviewsService,
  ) {}

  @Get('overview')
  overview(@Query() q: OverviewQuery) {
    return this.evaluations.overview(q);
  }

  @Get('runs')
  runs(@Query() { cursor, limit, ...filter }: RunsPageQuery) {
    return this.evaluations.runs(filter, { cursor, limit });
  }

  @Get('runs/:id')
  run(@Param('id', ParseUUIDPipe) id: string) {
    return this.evaluations.run(id);
  }

  @Get('runs/:id/results')
  results(@Param('id', ParseUUIDPipe) id: string, @Query() q: ResultsQuery) {
    return this.evaluations.results(id, q);
  }

  @Get('runs/:id/safety')
  safety(@Param('id', ParseUUIDPipe) id: string) {
    return this.evaluations.safety(id);
  }

  @Get('runs/:id/export.json')
  async exportJson(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const artifact = await this.evaluations.exportRun(id);
    res.setHeader('Content-Disposition', `attachment; filename="evaluation-${id}.artifact.json"`);
    return artifact;
  }

  @Get('runs/:id/export.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async exportCsv(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const csv = await this.evaluations.exportCsv(id);
    res.setHeader('Content-Disposition', `attachment; filename="evaluation-${id}.csv"`);
    return csv;
  }

  @Get('runs/:id/report.md')
  @Header('Content-Type', 'text/markdown; charset=utf-8')
  async report(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const report = await this.evaluations.report(id);
    res.setHeader('Content-Disposition', `attachment; filename="evaluation-${id}.md"`);
    return report;
  }

  @Get('runs/:id/usage')
  usage(@Param('id', ParseUUIDPipe) id: string) {
    return this.evaluations.usage(id);
  }

  @Get('models')
  models(@Query() q: ModelsQuery) {
    return this.evaluations.models(q.runs);
  }

  @Get('prompts')
  prompts() {
    return this.evaluations.prompts();
  }

  @Get('prompts/compare')
  comparePrompts(@Query() q: PromptsQuery) {
    return this.evaluations.comparePrompts(q.from, q.to);
  }

  @Get('reviews/queue')
  queue(@Query() q: QueueQuery) {
    return this.reviews.queue(q.runId);
  }

  @Get('reviews/agreement')
  agreement() {
    return this.reviews.agreement();
  }

  @Post('reviews')
  @Requires('evaluation.review')
  review(@Body() body: ReviewBody, @CurrentStaff() staff: StaffActor) {
    return this.reviews.add(body, staff);
  }

  @Post('review-requests')
  @Requires('evaluation.review')
  requestReview(@Body() body: ReviewRequestBody, @CurrentStaff() staff: StaffActor) {
    return this.reviews.request(body.attemptId, body.why, staff);
  }

  @Get('results/:id')
  result(@Param('id', ParseUUIDPipe) id: string) {
    return this.evaluations.result(id);
  }

  @Get('compare')
  compare(@Query() q: CompareQuery) {
    return this.evaluations.compare(q.baseline, q.candidate);
  }

  @Get('failures')
  failures(@Query() q: FailuresQuery) {
    return this.evaluations.failures(q);
  }

  /** An artifact file, as the runner wrote it. The same file twice changes nothing. */
  @Post('imports')
  @UseGuards(StaffGuard, StaffThrottlerGuard)
  @Throttle({ default: { limit: IMPORT_LIMIT.requests, ttl: IMPORT_LIMIT.perMs } })
  @Requires('evaluation.manage')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_ARTIFACT_BYTES, files: 1, fields: 0 } }))
  @UseFilters(UploadTooLargeFilter)
  async import(@UploadedFile() file: Express.Multer.File | undefined, @CurrentStaff() staff: StaffActor) {
    let content: unknown;
    try {
      content = JSON.parse(file!.buffer.toString('utf8'));
    } catch {
      throw httpError(HttpStatus.BAD_REQUEST, 'INVALID_ARTIFACT', 'Choose the .artifact.json file the evaluation wrote.');
    }
    return this.evaluations.import(content, staff);
  }

  @Post('baseline')
  @Requires('evaluation.manage')
  approveBaseline(@Body() body: BaselineBody, @CurrentStaff() staff: StaffActor) {
    return this.evaluations.approveBaseline(body.runId, body.why.trim(), staff);
  }
}
