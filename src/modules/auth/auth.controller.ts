import {
  Body,
  Controller,
  Get,
  GoneException,
  Header,
  HttpCode,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { CasdoorAuthService } from './casdoor-auth.service';
import { RegisterDto, LoginDto, UpdateProfileDto } from './dto/auth.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly casdoor: CasdoorAuthService,
  ) {}

  @Get('config')
  @Header('Cache-Control', 'no-store')
  authConfig() {
    return { provider: this.casdoor.settings ? 'casdoor' : 'legacy' };
  }

  @Get('login')
  @Header('Cache-Control', 'no-store')
  loginWithCasdoor(
    @Res() response: Response,
    @Query('returnTo') returnTo: unknown,
  ) {
    return this.casdoor.begin(response, 'login', returnTo);
  }

  @Get('register')
  @Header('Cache-Control', 'no-store')
  registerWithCasdoor(
    @Res() response: Response,
    @Query('returnTo') returnTo: unknown,
  ) {
    return this.casdoor.begin(response, 'register', returnTo);
  }

  @Get('callback')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  casdoorCallback(@Req() request: Request, @Res() response: Response) {
    return this.casdoor.complete(request, response);
  }

  @Post('logout')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.casdoor.logout(request, response);
  }

  @Post('register')
  async register(@Body() registerDto: RegisterDto) {
    if (this.casdoor.settings) throw new GoneException('请使用统一注册');
    return this.authService.register(
      registerDto.username,
      registerDto.email,
      registerDto.password,
    );
  }

  @Post('login')
  async login(@Body() loginDto: LoginDto) {
    if (this.casdoor.settings) throw new GoneException('请使用统一登录');
    return this.authService.login(loginDto.email, loginDto.password);
  }

  @Post('legacy-login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  legacyLogin(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Body() dto: LoginDto,
  ) {
    return this.casdoor.loginUnlinked(
      request,
      response,
      dto.email,
      dto.password,
    );
  }

  @Get('me')
  @Header('Cache-Control', 'no-store')
  @UseGuards(JwtAuthGuard)
  async getCurrentUser(@CurrentUser() userId: string) {
    return this.authService.getCurrentUser(userId);
  }

  @Put('profile')
  @UseGuards(JwtAuthGuard)
  async updateProfile(
    @CurrentUser() userId: string,
    @Body() updateProfileDto: UpdateProfileDto,
  ) {
    return this.authService.updateProfile(
      userId,
      updateProfileDto.displayName,
      updateProfileDto.bio,
    );
  }
}
