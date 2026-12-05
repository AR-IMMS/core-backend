import {
  BadRequestException,
  ConflictException,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger';
import { z, ZodError } from 'zod';
import { AuditSequenceConflictError } from '../application/user-provisioning.service';
import { AuthRateLimitExceededError } from '../application/auth.service';
import {
  InvalidSetupTokenError,
  UserSetupService,
} from '../application/user-setup.service';
import { PublicRoute } from '@platform/http/api';

const completeSetupSchema = z
  .object({
    token: z.string().min(32).max(512),
    new_password: z.string().min(12).max(256),
  })
  .strict();

@ApiTags('IAM Authentication')
@Controller('auth/account-setup')
export class AccountSetupController {
  constructor(private readonly setup: UserSetupService) {}

  @Post()
  @PublicRoute()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Complete initial account setup with a one-time token',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['token', 'new_password'],
      additionalProperties: false,
      properties: {
        token: {
          type: 'string',
          minLength: 32,
          maxLength: 512,
          writeOnly: true,
        },
        new_password: {
          type: 'string',
          minLength: 12,
          maxLength: 256,
          writeOnly: true,
        },
      },
    } satisfies SchemaObject,
  })
  @ApiOkResponse({ description: 'Initial password set; response is no-store.' })
  @ApiBadRequestResponse({
    description: 'Token is invalid, expired, or request is invalid.',
  })
  @ApiConflictResponse({ description: 'Account changed concurrently.' })
  @ApiTooManyRequestsResponse({
    description: 'Account setup rate limit exceeded.',
  })
  async complete(
    @Req() request: { readonly body: unknown; readonly ip?: string },
    @Res({ passthrough: true }) response: Response,
  ) {
    let input: z.infer<typeof completeSetupSchema>;
    try {
      input = completeSetupSchema.parse(request.body);
    } catch (error) {
      if (error instanceof ZodError)
        throw new BadRequestException({
          message: 'Invalid account setup request',
        });
      throw error;
    }
    response.setHeader('Cache-Control', 'no-store');
    try {
      await this.setup.checkSetupRateLimit(request.ip ?? 'unknown');
      await this.setup.completeSetup({
        token: input.token,
        newPassword: input.new_password,
      });
    } catch (error) {
      if (error instanceof InvalidSetupTokenError) {
        throw new BadRequestException(
          'Account setup token is invalid or expired',
        );
      }
      if (error instanceof AuthRateLimitExceededError) {
        response.setHeader('Retry-After', String(error.retryAfterSeconds));
        throw new HttpException(
          'Too many account setup attempts',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      if (error instanceof AuditSequenceConflictError) {
        throw new ConflictException('Account changed concurrently');
      }
      throw error;
    }
    return { changed: true };
  }
}
