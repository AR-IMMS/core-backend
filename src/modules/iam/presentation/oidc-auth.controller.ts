import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PublicRoute } from '@platform/http/api';
import { z, ZodError } from 'zod';
import {
  OidcAuthenticationError,
  OidcAuthService,
  OidcConfigurationError,
} from '../application/oidc-auth.service';

const oidcCallbackBodySchema = z
  .object({
    code: z.string().trim().min(1).max(2048),
    state: z.string().trim().min(1).max(512),
  })
  .strict();

@ApiTags('IAM SSO')
@Controller('auth/sso')
export class OidcAuthController {
  constructor(private readonly oidc: OidcAuthService) {}

  @Get('providers')
  @PublicRoute()
  @ApiOperation({ summary: 'List configured enterprise OIDC SSO providers' })
  listProviders() {
    return { providers: this.oidc.listProviders() };
  }

  @Get('oidc/:providerId/start')
  @PublicRoute()
  @ApiOperation({
    summary: 'Generate OIDC PKCE S256 authorization URL and single-use state',
  })
  async startOidc(
    @Param('providerId') providerId: string,
    @Res({ passthrough: true }) response?: Response,
  ) {
    response?.setHeader('Cache-Control', 'no-store');
    try {
      return await this.oidc.startLogin(providerId);
    } catch (error) {
      if (error instanceof OidcConfigurationError) {
        throw new NotFoundException(error.message);
      }
      throw error;
    }
  }

  @Post('oidc/:providerId/callback')
  @PublicRoute()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Exchange OIDC authorization code with PKCE verifier for AR-IMMS session tokens',
  })
  async callbackOidc(
    @Param('providerId') providerId: string,
    @Req() request: { readonly body: unknown },
    @Res({ passthrough: true }) response?: Response,
  ) {
    response?.setHeader('Cache-Control', 'no-store');
    let body;
    try {
      body = oidcCallbackBodySchema.parse(request.body);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new BadRequestException({
          message: 'Invalid OIDC callback body',
        });
      }
      throw error;
    }
    try {
      const tokenSet = await this.oidc.completeCallback({
        providerId,
        code: body.code,
        state: body.state,
      });
      return {
        access_token: tokenSet.accessToken,
        refresh_token: tokenSet.refreshToken,
        token_type: tokenSet.tokenType,
        expires_in: tokenSet.expiresIn,
        refresh_expires_at: tokenSet.refreshExpiresAt.toISOString(),
        must_change_password: tokenSet.mustChangePassword,
      };
    } catch (error) {
      if (error instanceof OidcConfigurationError) {
        throw new NotFoundException(error.message);
      }
      if (error instanceof OidcAuthenticationError) {
        throw new UnauthorizedException(error.message);
      }
      throw error;
    }
  }
}
