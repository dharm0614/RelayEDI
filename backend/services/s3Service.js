import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const localDir = path.join(__dirname, "../uploads");
fs.mkdirSync(localDir, { recursive: true });

export async function storeInvoiceImage({ buffer, filename, contentType }) {
  if (process.env.AWS_S3_BUCKET && process.env.AWS_ACCESS_KEY_ID) {
    const { S3Client, PutObjectCommand } = await import("@aws-sdk/client-s3");
    const client = new S3Client({ region: process.env.AWS_REGION || "us-east-1" });
    const key = `invoices/${Date.now()}-${filename}`;
    await client.send(
      new PutObjectCommand({
        Bucket: process.env.AWS_S3_BUCKET,
        Key: key,
        Body: buffer,
        ContentType: contentType,
      })
    );
    return { backend: "s3", url: `s3://${process.env.AWS_S3_BUCKET}/${key}` };
  }
  const dest = path.join(localDir, filename);
  await fs.promises.writeFile(dest, buffer);
  return { backend: "local", url: `/uploads/${filename}` };
}
