import { Module } from '@nestjs/common';
import { KnowledgeRetrievalService } from './knowledge-retrieval.service';
import { UnifiedKnowledgeRetrievalService } from './unified-knowledge-retrieval.service';
import { KnowledgeObjectStorage } from './knowledge-object-storage';
import { UsageModule } from '../metering/usage.module';
import {
  OpenAiEmbeddingProvider,
  EMBEDDING_PROVIDER,
} from './embedding-provider';
import { KnowledgeIndexingWorkerService } from './knowledge-indexing.service';
import { WebsiteFetchPolicyService } from './website/website-fetch-policy.service';
import { WebsiteCrawlWorkerService } from './website/website-crawl-worker.service';

@Module({
  imports: [UsageModule],
  providers: [
    KnowledgeRetrievalService,
    UnifiedKnowledgeRetrievalService,
    KnowledgeObjectStorage,
    OpenAiEmbeddingProvider,
    { provide: EMBEDDING_PROVIDER, useExisting: OpenAiEmbeddingProvider },
    KnowledgeIndexingWorkerService,
    WebsiteFetchPolicyService,
    WebsiteCrawlWorkerService,
  ],
  exports: [
    KnowledgeRetrievalService,
    UnifiedKnowledgeRetrievalService,
    KnowledgeObjectStorage,
    KnowledgeIndexingWorkerService,
    WebsiteFetchPolicyService,
    WebsiteCrawlWorkerService,
  ],
})
export class KnowledgeModule {}
