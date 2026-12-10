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
import { LogtoAuthService } from './logto-auth.service';
import { RegisterDto, LoginDto, UpdateProfileDto } from './dto/auth.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly logto: LogtoAuthService,
  ) {}

  @Get('config')
  @Header('Cache-Control', 'no-store')
  authConfig() {
    return { provider: this.logto.settings ? 'logto' : 'legacy' };
  }

  @Get('login')
  @Header('Cache-Control', 'no-store')
  loginWithLogto(
    @Res() response: Response,
    @Query('returnTo') returnTo: unknown,
  ) {
    return this.logto.begin(response, 'login', returnTo);
  }

  @Get('register')
  @Header('Cache-Control', 'no-store')
  registerWithLogto(
    @Res() response: Response,
    @Query('returnTo') returnTo: unknown,
  ) {
    return this.logto.begin(response, 'register', returnTo);
  }

  @Get('callback')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  logtoCallback(@Req() request: Request, @Res() response: Response) {
    return this.logto.complete(request, response);
  }

  @Post('logout')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.logto.logout(request, response);
  }

  @Post('register')
  async register(@Body() registerDto: RegisterDto) {
    if (this.logto.settings) throw new GoneException('请使用统一注册');
    return this.authService.register(
      registerDto.username,
      registerDto.email,
      registerDto.password,
    );
  }

  @Post('login')
  async login(@Body() loginDto: LoginDto) {
    if (this.logto.settings) throw new GoneException('请使用统一登录');
    return this.authService.login(loginDto.email, loginDto.password);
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
