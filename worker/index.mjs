export default {
  async email(message, env) {
    const endpoint = new URL(env.ROOKERY_INGEST_URL);
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password) {
      throw new Error("ROOKERY_INGEST_URL must be an HTTPS URL without credentials");
    }
    if (!env.ROOKERY_INGEST_TOKEN) {
      throw new Error("ROOKERY_INGEST_TOKEN is required");
    }

    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "manual",
      headers: {
        Authorization: `Bearer ${env.ROOKERY_INGEST_TOKEN}`,
        "Content-Type": "message/rfc822",
        "X-Envelope-From": encodeURIComponent(message.from || "<>"),
        "X-Envelope-To": encodeURIComponent(message.to),
      },
      body: message.raw,
    });

    if (response.status !== 201) {
      throw new Error(`Rookery ingestion returned HTTP ${response.status}`);
    }
  },
};
