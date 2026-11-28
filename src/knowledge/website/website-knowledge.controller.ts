import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  MerchantCsrfGuard,
  MerchantSessionGuard,
  principal,
  type MerchantRequest,
} from '../../Auth/auth.guards';
import { WebsiteKnowledgeService } from './website-knowledge.service';

@Controller('merchant/businesses/:businessId/website-knowledge/sources')
@UseGuards(MerchantSessionGuard)
export class WebsiteKnowledgeController {
  constructor(private readonly websites: WebsiteKnowledgeService) {}

  @Get()
  list(
    @Req() request: MerchantRequest,
    @Param('businessId') businessId: string,
  ) {
    return this.websites.list(principal(request), businessId);
  }

  @Post()
  @UseGuards(MerchantCsrfGuard)
  create(
    @Req() request: MerchantRequest,
    @Param('businessId') businessId: string,
    @Body() body: unknown,
  ) {
    return this.websites.create(principal(request), businessId, body);
  }

  @Post(':sourceId/verify')
  @UseGuards(MerchantCsrfGuard)
  verify(
    @Req() request: MerchantRequest,
    @Param('businessId') businessId: string,
    @Param('sourceId') sourceId: string,
    @Body() body: unknown,
  ) {
    return this.websites.verify(principal(request), businessId, sourceId, body);
  }

  @Post(':sourceId/challenge')
  @UseGuards(MerchantCsrfGuard)
  issueChallenge(
    @Req() request: MerchantRequest,
    @Param('businessId') businessId: string,
    @Param('sourceId') sourceId: string,
  ) {
    return this.websites.issueChallenge(
      principal(request),
      businessId,
      sourceId,
    );
  }

  @Post(':sourceId/authorize')
  @UseGuards(MerchantCsrfGuard)
  authorize(
    @Req() request: MerchantRequest,
    @Param('businessId') businessId: string,
    @Param('sourceId') sourceId: string,
    @Body() body: unknown,
  ) {
    return this.websites.authorize(
      principal(request),
      businessId,
      sourceId,
      body,
    );
  }

  @Post(':sourceId/crawl')
  @UseGuards(MerchantCsrfGuard)
  crawl(
    @Req() request: MerchantRequest,
    @Param('businessId') businessId: string,
    @Param('sourceId') sourceId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ) {
    return this.websites.startCrawl(
      principal(request),
      businessId,
      sourceId,
      key,
      body,
    );
  }

  @Get(':sourceId/pages')
  pages(
    @Req() request: MerchantRequest,
    @Param('businessId') businessId: string,
    @Param('sourceId') sourceId: string,
  ) {
    return this.websites.pages(principal(request), businessId, sourceId);
  }

  @Patch(':sourceId/pages/:pageId')
  @UseGuards(MerchantCsrfGuard)
  selectPage(
    @Req() request: MerchantRequest,
    @Param('businessId') businessId: string,
    @Param('sourceId') sourceId: string,
    @Param('pageId') pageId: string,
    @Body() body: unknown,
  ) {
    return this.websites.selectPage(
      principal(request),
      businessId,
      sourceId,
      pageId,
      body,
    );
  }

  @Post(':sourceId/pages/:pageId/publish')
  @UseGuards(MerchantCsrfGuard)
  publish(
    @Req() request: MerchantRequest,
    @Param('businessId') businessId: string,
    @Param('sourceId') sourceId: string,
    @Param('pageId') pageId: string,
  ) {
    return this.websites.publishPage(
      principal(request),
      businessId,
      sourceId,
      pageId,
    );
  }

  @Post(':sourceId/revoke')
  @UseGuards(MerchantCsrfGuard)
  revoke(
    @Req() request: MerchantRequest,
    @Param('businessId') businessId: string,
    @Param('sourceId') sourceId: string,
  ) {
    return this.websites.revoke(principal(request), businessId, sourceId);
  }
}
