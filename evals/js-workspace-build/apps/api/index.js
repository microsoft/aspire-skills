import { createServer } from "node:http";
import { greeting } from "@demo/contracts";
import { format } from "@demo/format";

createServer((_, response) => response.end(format(greeting)))
  .listen(Number(process.env.PORT ?? 3000));
