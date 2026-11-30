import http from 'node:http';
import handler from './server.mjs';
const port=Number(process.env.PORT||3000);
http.createServer(handler).listen(port,()=>console.log(`Relay listening on ${port}`));
