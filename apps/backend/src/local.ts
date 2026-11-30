import app from "./server.js";

const PORT = Number(process.env.PORT) || 5000;

const server = app.listen(PORT, () => {
    console.log(`H-Bee HMS API running at http://localhost:${PORT}`);
});

async function shutdown() {
    server.close();
    process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);