import { createBuilder } from "./.aspire/modules/aspire.mjs";

const builder = await createBuilder();

const redis = await builder.addRedis("cache");
const api = await builder
  .addDotnetProject("apiservice", "../api/Api.csproj")
  .withReference(redis);

await builder
  .addDotnetProject("web", "../web/Web.csproj")
  .withReference(api)
  .withExternalHttpEndpoints();

await builder.build().run();
