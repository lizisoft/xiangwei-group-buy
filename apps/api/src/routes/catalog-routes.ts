import type { ProductImages } from "../modules/media/product-images.js";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { catalogSkuSchema, productCategorySchema } from "@hometown/api-contracts";
import { BusinessError, moneyCents } from "@hometown/domain";
import { requireActor } from "../modules/auth/auth.js";
import type { CommerceStore } from "../modules/core/store.js";
import type { CatalogSku, ProductCategory } from "../modules/core/types.js";
import { calculateNetSalesSnapshot } from "../modules/catalog/catalog-sales.js";
import type { AuditInTransactionFn } from "./route-helpers.js";

export interface CatalogRouteDependencies {
  store: CommerceStore;
  detailImages: ProductImages;
  auditInTransaction: AuditInTransactionFn;
}

export function registerCatalogRoutes(
  app: FastifyInstance,
  dependencies: CatalogRouteDependencies,
): void {
  const { store, detailImages, auditInTransaction } = dependencies;
  app.get("/api/v1/admin/catalog/skus", async (request) => {
    requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const sales = (await calculateNetSalesSnapshot(store)).quantities;
    return { data: (await store.listCatalogSkus()).map((sku) => ({
      ...sku,
      product: {
        ...sku.product,
        imageUrls: sku.product.imageUrls?.length ? sku.product.imageUrls : (sku.product.imageUrl ? [sku.product.imageUrl] : []),
        description: sku.product.description ?? "",
        detailImageUrls: sku.product.detailImageUrls ?? [],
        salesQuantity: sales.get(sku.id) ?? 0,
      },
    })) };
  });
  app.get("/api/v1/admin/catalog/categories", async (request) => {
    requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const query = request.query as { includeInactive?: string };
    return {
      data: await store.listProductCategories(query.includeInactive === "true"),
    };
  });
  app.post("/api/v1/admin/catalog/categories", async (request, reply) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const input = productCategorySchema.parse(request.body);
    const value = await store.transaction(async (transactionStore) => {
      const existing = await transactionStore.listProductCategories(true);
      if (existing.some((item) => item.name === input.name && item.id !== input.id))
        throw new BusinessError("RESOURCE_IN_USE", "分类名称已存在", 409);
      const now = new Date().toISOString();
      const category: ProductCategory = {
        id: input.id ?? randomUUID(),
        name: input.name,
        iconKey: input.iconKey ?? existing.find((item) => item.id === input.id)?.iconKey ?? "basket",
        sortOrder: input.sortOrder,
        status: input.status,
        createdAt: existing.find((item) => item.id === input.id)?.createdAt ?? now,
        updatedAt: now,
      };
      await transactionStore.saveProductCategory(category);
      await auditInTransaction(
        transactionStore,
        request,
        actor.userId,
        "PRODUCT_CATEGORY_SAVED",
        "PRODUCT_CATEGORY",
        category.id,
        existing.find((item) => item.id === category.id) ?? null,
        category,
      );
      return category;
    });
    return reply.status(input.id ? 200 : 201).send({ data: value });
  });
  app.delete("/api/v1/admin/catalog/categories/:id", async (request, reply) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const { id } = request.params as { id: string };
    const category = await store.getProductCategory(id);
    if (!category)
      throw new BusinessError("RESOURCE_NOT_FOUND", "分类不存在", 404);
    const deleted = await store.transaction(async (transactionStore) => {
      const ok = await transactionStore.deleteProductCategory(id);
      if (!ok)
        throw new BusinessError(
          "RESOURCE_IN_USE",
          "分类仍被商品引用，只能停用，不能删除",
          409,
        );
      await auditInTransaction(
        transactionStore,
        request,
        actor.userId,
        "PRODUCT_CATEGORY_DELETED",
        "PRODUCT_CATEGORY",
        id,
        category,
        null,
      );
      return ok;
    });
    return reply.send({ data: { deleted } });
  });
  app.post("/api/v1/admin/catalog/skus", async (request, reply) => {
    const actor = requireActor(request, ["OPERATOR", "SUPER_ADMIN"]);
    const input = catalogSkuSchema.parse(request.body);
    const imageUrls = input.imageUrls.length ? input.imageUrls : (input.imageUrl ? [input.imageUrl] : []);
    const imageUrl = imageUrls[0] ?? null;
    for (const image of [...imageUrls, ...input.detailImageUrls]) await detailImages.validateReference(image);
    const { existing, value } = await store.transaction(
      async (transactionStore) => {
        const existing = input.id
          ? await transactionStore.getCatalogSku(input.id)
          : null;
        const now = new Date().toISOString();
        const value: CatalogSku = {
          id: input.id ?? randomUUID(),
          productId: input.productId ?? randomUUID(),
          categoryId:
            input.categoryId === undefined
              ? existing?.categoryId ?? null
              : input.categoryId,
          name: input.skuName,
          retailPriceCents: moneyCents(input.retailPriceCents),
          defaultSellableQuantity: input.defaultSellableQuantity,
          status: input.status,
          product: {
            id: input.productId ?? existing?.productId ?? randomUUID(),
            title: input.title,
            category: input.category,
            origin: input.origin,
            imageUrl,
            imageUrls,
            description: input.description,
            detailImageUrls: input.detailImageUrls,
            salesQuantity: 0,
            storageType: "NORMAL_TEMPERATURE",
            status: input.status === "ACTIVE" ? "ACTIVE" : "DRAFT",
          },
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        if (input.categoryId) {
          const category = await transactionStore.getProductCategory(input.categoryId);
          if (!category || category.status !== "ACTIVE")
            throw new BusinessError(
              "VALIDATION_ERROR",
              "请选择有效的启用分类",
              409,
            );
          value.categoryId = category.id;
          value.product.category = category.name;
        } else if (input.categoryId === undefined && existing?.categoryId) {
          const category = await transactionStore.getProductCategory(existing.categoryId);
          if (category) value.product.category = category.name;
        }
        value.productId = value.product.id;
        if (existing?.status === "ACTIVE" && value.status === "INACTIVE") {
          const [activeCampaignReference, unfinishedOrders] = await Promise.all([
            transactionStore.countActiveCampaignReferencesForCatalogSku(value.id, ["OPEN", "CLOSING", "LOCKED", "FULFILLING", "POSTPONED"]),
            transactionStore.searchOrders({catalogSkuId: value.id, excludeStatuses: ["CANCELLED", "REFUNDED", "COMPLETED"], page: 1, pageSize: 1}),
          ]);
          if (activeCampaignReference || unfinishedOrders.total)
            throw new BusinessError(
              "RESOURCE_IN_USE",
              "商品仍有进行中团期或未完成订单，不能停用",
              409,
              {
                campaignCount: activeCampaignReference,
                unfinishedOrderCount: unfinishedOrders.total,
              },
            );
        }
        await transactionStore.saveCatalogSku(value);
        await auditInTransaction(
          transactionStore,
          request,
          actor.userId,
          "CATALOG_SKU_SAVED",
          "CATALOG_SKU",
          value.id,
          existing,
          value,
        );
        return { existing, value };
      },
    );
    return reply.status(existing ? 200 : 201).send({ data: value });
  });
}
