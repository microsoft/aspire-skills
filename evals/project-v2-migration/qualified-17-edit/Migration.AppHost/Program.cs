using Aspire.Hosting;

var builder = DistributedApplication.CreateBuilder(args);
var api = builder.AddProject("api", "../Migration.Api/Migration.Api.csproj");
builder.Build().Run();
