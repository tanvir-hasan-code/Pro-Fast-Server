const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const multer = require("multer");
var admin = require("firebase-admin");
const upload = multer();
const {
  MongoClient,
  ObjectId,
  ServerApiVersion,
  MongoCryptAzureKMSRequestError,
} = require("mongodb");

dotenv.config();
const app = express();
const port = process.env.PORT || 5000;

const stripe = require("stripe")(process.env.PAYMENT_GATEWAY_KEY);
// Middleware
app.use(cors());
app.use(express.json());

// const serviceAccount = require("./profast-firebase-admin-key.json");

const decoded = Buffer.from(process.env.FIREBASE_ADMIN_KEY, 'base64').toString('utf8')
const serviceAccount = JSON.parse(decoded); 


admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

// MongoDB Connected

const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.ot8ggjo.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;
// Create a MongoClient with a MongoClientOptions object to set the Stable API version

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

async function run() {
  try {
    // await client.connect();
    const parcelCollections = client.db("parcelDB").collection("parcels");
    const paymentsCollection = client.db("parcelDB").collection("payments");
    const usersCollections = client.db("parcelDB").collection("users");
    const riderCollections = client.db("parcelDB").collection("riders");

    // Custom MiddleWare

    const verifyFBToken = async (req, res, next) => {
      const authHeader = req.headers.authorization;

      if (!authHeader) {
        return res.status(401).send({ message: "unauthorized access" });
      }

      const token = authHeader.split(" ")[1];

      if (!token) {
        return res.status(401).send({ message: "unauthorized access" });
      }
      // verify Token

      try {
        const decoded = await admin.auth().verifyIdToken(token);
        req.decoded = decoded;
        next();
      } catch (error) {
        return res.status(401).send({ message: "forbidden access" });
      }
    };

    const verifyEmail = async (req, res, next) => {
      if (req.query.email !== req.decoded.email) {
        return res.status(401).send({ message: "forbidden access" });
      }
      next();
    };

    const verifyAdmin = async (req, res, next) => {
      const email = req.decoded.email;

      const emailRole = await usersCollections.findOne({ email });

      if (!emailRole || emailRole.role !== "admin") {
        return res.status(403).send({ message: "Forbidden Access" });
      }
      next();
    };
    const verifyRider = async (req, res, next) => {
      const email = req.decoded.email;

      const emailRole = await usersCollections.findOne({ email });

      if (!emailRole || emailRole.role !== "rider") {
        return res.status(403).send({ message: "Forbidden Access" });
      }
      next();
    };

    app.get("/", (req, res) => {
      res.send("Hello From ProFast Root");
    });
    app.post("/sendParcel", async (req, res) => {
      const parcelInfo = req.body;
      const result = await parcelCollections.insertOne(parcelInfo);
      res.send(result);
    });

    app.post("/users", async (req, res) => {
      const { email } = req.body;
      console.log(email);
      const userExists = await usersCollections.findOne({ email });
      if (userExists) {
        return res
          .status(200)
          .send({ message: "User already Exists", inserted: true });
      }
      const userInfo = req.body;

      const userRes = await usersCollections.insertOne(userInfo);
      res.send(userRes);
    });

    app.get("/users", verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const { search } = req.query;

        let query = {};
        if (search && search.trim() !== "") {
          const regex = new RegExp(search.trim(), "i");
          query = { email: { $regex: regex } };
        }

        const users = await usersCollections.find(query).toArray();
        res.status(200).send(users);
      } catch (error) {
        console.error("Error fetching users:", error);
        res
          .status(500)
          .send({ message: "Error fetching users", error: error.message });
      }
    });

    app.get("/users/:id", verifyFBToken, async (req, res) => {
      try {
        const { id } = req.params;
        if (!ObjectId.isValid(id)) {
          return res.status(400).send({ message: "Invalid user id" });
        }
        const user = await usersCollections.findOne({ _id: new ObjectId(id) });
        if (!user) return res.status(404).send({ message: "User not found" });
        res.send(user);
      } catch (error) {
        console.error("Error fetching user:", error);
        res.status(500).send({ message: "Server error", error: error.message });
      }
    });

    // Make Admin
    app.patch(
      "/users/make-admin/:id",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        const id = req.params.id;
        const { previousRole } = req.body;
        await usersCollections.updateOne(
          { _id: new ObjectId(id) },
          { $set: { role: "admin", previousRole: previousRole } }
        );
        res.send({ success: true });
      }
    );

    // Remove Admin
    app.patch(
      "/users/remove-admin/:id",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        const id = req.params.id;
        const user = await usersCollections.findOne({ _id: new ObjectId(id) });
        const newRole = user.previousRole || "user"; // fallback
        await usersCollections.updateOne(
          { _id: new ObjectId(id) },
          { $set: { role: newRole }, $unset: { previousRole: "" } }
        );
        res.send({ success: true });
      }
    );

    app.get("/admin/cashouts", verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const pendingCashouts = await parcelCollections
          .find({ cashOutStatus: "Pending" })
          .project({
            _id: 1,
            riderInfo: 1,
            receiverName: 1,
            cost: 1,
            currentStatus: 1,
            cashOutStatus: 1,
          })
          .toArray();

        res.send(pendingCashouts);
      } catch (error) {
        console.error("Error fetching cashouts:", error);
        res.status(500).send({ message: "Internal Server Error" });
      }
    });

    app.patch(
      "/admin/cashouts/:id",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        try {
          const id = req.params.id;
          const { action } = req.body; // 'accept' or 'reject'

          if (!["accept", "reject"].includes(action)) {
            return res.status(400).send({ message: "Invalid action" });
          }

          const newStatus = action === "accept" ? "Cashed Out" : "Reject";

          const result = await parcelCollections.updateOne(
            { _id: new ObjectId(id) },
            { $set: { cashOutStatus: newStatus } }
          );

          if (result.modifiedCount > 0) {
            res.send({
              success: true,
              message: "Cashout updated successfully",
            });
          } else {
            res
              .status(404)
              .send({ success: false, message: "Parcel not found" });
          }
        } catch (error) {
          console.error("Error updating cashout:", error);
          res.status(500).send({ message: "Internal Server Error" });
        }
      }
    );

    app.get(
      "/parcels/status-count",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        const pipeline = [
          {
            $group: {
              _id: "$currentStatus",
              count: { $sum: 1 },
            },
          },
        ];

        const result = await parcelCollections.aggregate(pipeline).toArray();
        res.send(result);
      }
    );

    //  User Role Check

    app.get("/users/:email/role", verifyFBToken, async (req, res) => {
      try {
        const email = req.params.email;
        if (!email) {
          return res.status(401).send({ message: "Email is Required" });
        }

        const user = await usersCollections.findOne({ email });

        if (!user) {
          return res.status(404).send({ message: "user not found" });
        }

        res.send({ role: user.role || "user" });
      } catch (err) {
        return res.status(500).send({ message: "Failed to get role" });
      }
    });

    app.get("/riders",verifyFBToken, verifyAdmin, async (req, res) => {
      const result = await riderCollections.find().toArray();
      res.send(result);
    });

    app.get("/parcels", verifyFBToken, async (req, res) => {
      try {
        const email = req.query.email;
        let query = {};

        if (email) {
          query = { createdBy: email };
        }

        const result = await parcelCollections.find(query).toArray();
        res.send(result);
      } catch (error) {
        console.error("Error fetching parcels:", error);
        res.status(500).send({ message: "Internal Server Error" });
      }
    });

    // Delete a parcel by ID
    app.delete("/parcels/:id", verifyFBToken, async (req, res) => {
      try {
        const id = req.params.id;
        const result = await parcelCollections.deleteOne({
          _id: new ObjectId(id),
        });

        if (result.deletedCount === 1) {
          res.send({ success: true, message: "Parcel deleted successfully" });
        } else {
          res.status(404).send({ success: false, message: "Parcel not found" });
        }
      } catch (error) {
        console.error("Error deleting parcel:", error);
        res
          .status(500)
          .send({ success: false, message: "Internal Server Error" });
      }
    });

    app.get("/parcels/:id", verifyFBToken, async (req, res) => {
      const { id } = req.params;
      const query = { _id: new ObjectId(id) };

      const parcels = await parcelCollections.findOne(query);

      if (!parcels) {
        res.status(404).send({ message: "Parcel Not Found" });
      }

      res.send(parcels);
    });

    app.post(
      "/riders",
      upload.none(),
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        const riderData = req.body;
        const result = await riderCollections.insertOne(riderData);
        res.send(result);
      }
    );

    // Assign Rider to Parcel
    app.patch(
      "/parcels/:id/assign",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        try {
          const { id } = req.params;
          const { name, email, phone, region } = req.body.riderInfo;
          console.log(name, email, phone, region);

          const result = await parcelCollections.updateOne(
            { _id: new ObjectId(id) },
            {
              $set: {
                riderInfo: {
                  name,
                  email,
                  phone,
                  region,
                  riderStatus: "Assigned",
                },
              },
            }
          );

          res.send(result);
        } catch (error) {
          console.error("Error assigning rider:", error);
          res.status(500).send({ message: "Error assigning rider" });
        }
      }
    );

    // Remove Rider from Parcel
    app.patch(
      "/parcels/:id/remove-rider",
      verifyFBToken,
      verifyAdmin,
      async (req, res) => {
        try {
          const { id } = req.params;
          const result = await parcelCollections.updateOne(
            { _id: new ObjectId(id) },
            {
              $set: {
                riderInfo: null,
              },
            }
          );
          res.send(result);
        } catch (error) {
          console.error("Error removing rider:", error);
          res.status(500).send({ message: "Error removing rider" });
        }
      }
    );

    // rider Email get parcels

    app.get("/rider/parcels", verifyFBToken, verifyRider, async (req, res) => {
      try {
        const email = req.query.email;
        const query = {
          "riderInfo.email": email,
          currentStatus: {
            $in: [
              "Collected",
              "In Transit",
              "Ready To Delivery",
              "not_collected",
              "Pending",
            ],
          },
        };
        if (!email)
          return res.status(400).send({ message: "Rider email required" });

        const parcels = await parcelCollections.find(query).toArray();

        res.send(parcels);
      } catch (error) {
        console.error("Error fetching rider parcels:", error);
        res.status(500).send({ message: "Internal Server Error" });
      }
    });

    // ✅ Rider Accept / Reject Action
    app.patch(
      "/rider/parcel/:id/action",
      verifyFBToken,
      verifyRider,
      async (req, res) => {
        try {
          const { id } = req.params;
          const { action } = req.body;

          const query = { _id: new ObjectId(id) };
          const parcel = await parcelCollections.findOne(query);
          if (!parcel)
            return res.status(404).send({ message: "Parcel not found" });

          let updatedFields = {};
          let message = "";
          let newTracking = null;

          if (action === "accept") {
            updatedFields = {
              "riderInfo.riderStatus": "Accepted",
              currentStatus: "Pending",
            };
            message = "Parcel accepted successfully!";
            newTracking = {
              status: "Accepted",
              timestamp: new Date(),
              message: "Rider accepted the parcel.",
            };
          } else if (action === "reject") {
            updatedFields = {
              riderInfo: null, // remove old rider
            };
            message = "Parcel rejected successfully!";
            // ❌ এখানে কোনো tracking push হবে না
          }

          const updateQuery = {
            $set: updatedFields,
          };

          // ✅ শুধুমাত্র accept হলে tracking push হবে
          if (newTracking) {
            updateQuery.$push = { trackingHistory: newTracking };
          }

          const result = await parcelCollections.updateOne(
            { _id: new ObjectId(id) },
            updateQuery
          );

          res.send({ success: true, updatedId: id, message });
        } catch (error) {
          console.error("Error in rider action:", error);
          res.status(500).send({ message: "Failed to update parcel action" });
        }
      }
    );

    // ✅ Rider Tracking Update API
    app.patch(
      "/rider/parcel/:id/tracking",
      verifyFBToken,
      verifyRider,
      async (req, res) => {
        try {
          const { id } = req.params;
          const { status, sentFromRegion, sentFromDistrict } = req.body;

          const parcel = await parcelCollections.findOne({
            _id: new ObjectId(id),
          });
          if (!parcel)
            return res.status(404).send({ message: "Parcel not found" });

          const newTracking = {
            status,
            timestamp: new Date(),
            message: `Parcel is now ${status}`,
          };

          const result = await parcelCollections.updateOne(
            { _id: new ObjectId(id) },
            {
              $set: {
                currentStatus: status,
              },
              $push: { trackingHistory: newTracking },
            }
          );

          res.send({
            success: true,
            message: "Tracking updated successfully!",
            result,
          });
        } catch (error) {
          console.error("Tracking update failed:", error);
          res.status(500).send({ message: "Tracking update failed" });
        }
      }
    );

    app.get(
      "/rider/complete-delivery",
      verifyFBToken,
      verifyRider,
      async (req, res) => {
        try {
          const email = req.query.email;
          if (!email)
            return res.status(400).send({ message: "Rider email required" });

          const parcels = await parcelCollections
            .find({
              "riderInfo.email": email,
              $or: [
                { currentStatus: "Delivered" },
                { currentStatus: { $regex: /^Sent From /i } },
                { currentStatus: "Returned" },
              ],
            })
            .project({
              receiverName: 1,
              receiverCenter: 1,
              receiverAddress: 1,
              cost: 1,
              currentStatus: 1,
              cashOutStatus: 1,
            })
            .toArray();

          res.send(parcels);
        } catch (error) {
          console.error("Error fetching complete delivery parcels:", error);
          res.status(500).send({ message: "Internal Server Error" });
        }
      }
    );

    // ✅ Rider Cash Out Request
    app.patch(
      "/rider/cashout/:id",
      verifyFBToken,
      verifyRider,
      async (req, res) => {
        try {
          const { id } = req.params;
          const result = await parcelCollections.updateOne(
            { _id: new ObjectId(id) },
            {
              $set: {
                cashOutStatus: "Pending",
                cashOutRequestDate: new Date(),
              },
            }
          );

          res.send(result);
        } catch (error) {
          console.error("Error updating cashout:", error);
          res.status(500).send({ message: "Internal Server Error" });
        }
      }
    );

    app.get("/pending", verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const pendingUsers = await riderCollections
          .find({ status: "pending" })
          .toArray();
        res.send(pendingUsers);
      } catch (error) {
        res
          .status(500)
          .json({ message: "Error fetching pending users", error });
      }
    });
    app.get("/active", verifyFBToken, verifyAdmin, async (req, res) => {
      try {
        const activeUsers = await riderCollections
          .find({ status: "active" })
          .toArray();
        res.send(activeUsers);
      } catch (error) {
        res.status(500).json({ message: "Error fetching active users", error });
      }
    });

    // PATCH route to update rider status
    app.patch("/users/:id", verifyFBToken, verifyAdmin, async (req, res) => {
      const { id } = req.params;
      const { status, email } = req.body; // expected: "active" or "rejected"

      if (!["active", "rejected", "deactivate"].includes(status)) {
        return res.status(400).json({ message: "Invalid status value" });
      }

      try {
        const result = await riderCollections.updateOne(
          { _id: new ObjectId(id) },
          { $set: { status } }
        );

        if (result.matchedCount === 0) {
          return res.status(404).json({ message: "Rider not found" });
        }

        if (status === "active") {
          const userQuery = { email };

          const updateDoc = {
            $set: {
              role: "rider",
            },
          };
          await usersCollections.updateOne(userQuery, updateDoc);
        }

        res.status(200).json({ message: `Rider status updated to ${status}` });
      } catch (error) {
        console.error(error);
        res.status(500).json({ message: "Error updating rider status", error });
      }
    });

    app.post("/create-payment-intent", async (req, res) => {
      const amountInCents = req.body.amountInCents;
      try {
        const paymentIntent = await stripe.paymentIntents.create({
          amount: amountInCents,
          currency: "usd",
          automatic_payment_methods: { enabled: true },
        });

        res.send({
          clientSecret: paymentIntent.client_secret,
        });
      } catch (error) {
        res.status(400).send({ error: error.message });
      }
    });

    app.post("/payments", async (req, res) => {
      try {
        const { parcelId, amountInCents, transactionId, payerEmail } = req.body;

        if (!transactionId || !parcelId) {
          return res
            .status(400)
            .send({ message: "Missing transactionId or parcelId" });
        }

        // 1) verify with Stripe to be safe
        const paymentIntent = await stripe.paymentIntents.retrieve(
          transactionId
        );

        if (!paymentIntent) {
          return res
            .status(404)
            .send({ message: "PaymentIntent not found in Stripe" });
        }

        if (paymentIntent.status !== "succeeded") {
          return res
            .status(400)
            .send({ message: "Payment not successful according to Stripe" });
        }

        // 2) check idempotency: transaction already recorded?
        const already = await paymentsCollection.findOne({ transactionId });
        if (already) {
          return res.send({
            acknowledged: true,
            alreadyRecorded: true,
            payment: already,
          });
        }

        // 3) insert payment history
        const paymentDoc = {
          parcelId: new ObjectId(parcelId),
          transactionId,
          amountInCents,
          amount: amountInCents / 100,
          payerEmail: payerEmail || paymentIntent.receipt_email || null,
          stripePaymentIntent: paymentIntent,
          createdAt: new Date(),
        };

        const insertResult = await paymentsCollection.insertOne(paymentDoc);

        // 4) update parcel document: mark as paid
        const updateResult = await parcelCollections.updateOne(
          { _id: new ObjectId(parcelId) },
          {
            $set: {
              currentStatus: "not_collected",
              paymentInfo: {
                transactionId,
                paidAt: new Date(),
                amount: amountInCents / 100,
              },
              paid_status: true,
            },
          }
        );

        res.send({
          acknowledged: true,
          paymentId: insertResult.insertedId,
          parcelUpdated: updateResult.modifiedCount === 1,
        });
      } catch (error) {
        console.error("Error in /payments:", error);
        res.status(500).send({ message: "Server error", error: error.message });
      }
    });

    app.get("/payments", verifyFBToken, async (req, res) => {
      const email = req.query.email;

      const query = {};
      if (email) {
        query.payerEmail = email;
      }
      const result = await paymentsCollection.find(query).toArray();
      res.send(result);
    });

    // Tracking Field

    app.get("/parcel/tracking", async (req, res) => {
      const { trackingId } = req.query;

      const result = await parcelCollections.findOne({ trackingId });
      if (!result) {
        return res.status(404).send({ message: "Parcel not found" });
      }
      res.send(result);
    });

    // await client.db("admin").command({ ping: 1 });
    // console.log(
    //   "Pinged your deployment. You successfully connected to MongoDB!"
    // );
  } finally {
    // await client.close();
  }
}
run().catch(console.dir);

// Start server
app.listen(port, () => {
  console.log(`Server running on http://localhost:${port}`);
});
