import mongoose, { isValidObjectId } from "mongoose";
import { Video } from "../models/video.model.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { deleteFromCloudinary, uploadOnCloudinary } from "../utils/cloudinary.js";
import { aggregatePaginate } from "mongoose-aggregate-paginate-v2";

const getAllVideos = asyncHandler(async (req, res) => {
  const { page = 1, limit = 10, query, sortBy, sortType, userId } = req.query;
  //TODO: get all videos based on query, sort, pagination
  const pipeline = [];

  // make a search-video index
  if(query){
    pipeline.push({
      $search: {
        index: "search-videos",
        text: {
          query: query,
          path: [ "title", "description"]
        }
      }
    })
  }

  if (userId) {
    if (!isValidObjectId(userId)) {
      throw new ApiError(400, "Invalid userId");
    }

    pipeline.push({
      $match: {
        owner: new mongoose.Types.ObjectId(userId)
      }
    });
  }

  pipeline.push({ $match: { isPublished: true } });

  if (sortBy && sortType) {
    pipeline.push({
      $sort: {
        [sortBy]: sortType === "asc" ? 1 : -1
      }
    });
  } else {
    pipeline.push({ $sort: { createdAt: -1 } });
  }

  pipeline.push(
    {
      $lookup: {
        from: "users",
        localField: "owner",
        foreignField: "_id",
        as: "ownerDetails",
        pipeline: [
          {
            $project: {
              username: 1,
              "avatar.url": 1
            }
          }
        ]
      }
    },
    {
      $unwind: "$ownerDetails"
    }
  )

  const options = {
    page: parseInt(page, 10),
    limit: parseInt(limit, 10)
  };

  const videoAggregate = Video.aggregate(pipeline)

  const paginatedVideos = await Video.aggregatePaginate(videoAggregate, options)
  
  res.status(200).json(new ApiResponse(200, paginatedVideos, "Videos fetched sucesfully"))
});

const publishAVideo = asyncHandler(async (req, res) => {
  // TODO: get video, upload to cloudinary, create video
  const { title, description } = req.body;
  const videoLocalPath = req.files?.videoFile[0]?.path;
  const thumbnailLocalPath = req.files?.thumbnail[0]?.path;

  if ([title, description].some((field) => field?.trim() === "")) {
    throw new ApiError(400, "All fields are required");
  }

  if (!thumbnailLocalPath) {
    throw new ApiError(400, "Thumbnail file is required");
  }

  if (!videoLocalPath) {
    throw new ApiError(400, "Video file is required");
  }

  const thumbnail = await uploadOnCloudinary(thumbnailLocalPath);

  if (!thumbnail) {
    throw new ApiError(400, "Error while uploading thumbnail");
  }

  const videoFile = await uploadOnCloudinary(videoLocalPath);

  if (!videoFile) {
    throw new ApiError(400, "Error while uploading thumbnail");
  }

  const video = await Video.create({
    title,
    description,
    videoFile: {
      url: videoFile.url,
      public_id: videoFile.public_id
    },
    thumbnail: {
      url: thumbnail.url,
      public_id: thumbnail.public_id
    },
    duration: videoFile.duration,
    owner: req.user._id,
    isPublished: false
  })

  return res.status(200).json(new ApiResponse(200,video,"Video uploaded Succesfully"))
});

const getVideoById = asyncHandler(async (req, res) => {
  //TODO: get video by id
  const { videoId } = req.params;
  const user = req.user._id;

  if(!videoId){
    throw new ApiError(400,"Video id not found or valid")
  }

  const video = await Video.aggregate([
    {
      $match: {
        _id: new mongoose.Types.ObjectId(videoId)
      }
    },
    {
      $lookup: {
        from: "users",
        localField: "owner",
        foreignField: "_id",
        as: "ownerInfo",
        pipeline: [
          {
            $project: {
              username: 1,
              "avatar.url": 1,
            }
          }
        ]
      }
    },
    {
      $unwind: "$ownerInfo"
    },
    {
      $lookup: {
        from: "subscriptions",
        let: {channelId: "$owner"},
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ["$channel", "$$channelId"] }, 
                  { $eq: ["$subscriber", new mongoose.Types.ObjectId(user)] } 
                ]
              }
            }
          }
        ],
        as: "subscriptionInfo"
      }
    },
    {
      $addFields: {
        isSubscribed: { $gt: [{ $size: "$subscriptionInfo"}, 0] }
      }
    },
    {
      $lookup:{
        from: "likes",
        localField: "_id",
        foreignField: "video",
        as: "videoLikes",
      }
    },
    {
      $addFields: {
        videoLikes: {
          $size: "$videoLikes"
        }
      }
    },
    {
      $lookup:{
        from: "comments",
        localField: "_id",
        foreignField: "video",
        as: "videoComments",
        pipeline: [
          {
            $lookup: {
              from: "users",
              localField: "owner",
              foreignField: "_id",
              as: "owner",
              pipeline: [
                {
                  $project: {
                    username: 1,
                    "avatar.url": 1
                  }
                }
              ]
            }
          },
          { $unwind: "$owner" },
          { 
            $project: { content: 1, createdAt: 1, owner: 1 }
          }
        ]
      }
    },
    {
      $project: {
        _id: 1,
        title: 1,
        description: 1,
        "videoFile.url": 1,
        "thumbnail.url": 1,
        ownerInfo: 1,
        isSubscribed: 1,         
        videoLikes: 1,      
        videoComments: 1,   
        createdAt: 1,
        duration: 1
      }
    }
  ])

  if(!video.length){
    throw new ApiError(404, "Video not found");
  }

  return res.status(200).json(new ApiResponse(200,video[0],"Video found succesfully"))
});

const updateVideo = asyncHandler(async (req, res) => {
  //TODO: update video details like title, description, thumbnail
  const { videoId } = req.params;
  const { title, description } = req.body;
  const thumbnail = req.file?.path;
  
  if(!videoId){
    throw new ApiError(400, "VideoId is missing")
  }

  const updatedFields = {};
  if(title) updatedFields.title = title;
  if(description) updatedFields.description = description;

  if(thumbnail){
    const video = await Video.findById(videoId)

    if(!video){
      throw new ApiError(404, "Video not found")
    }

    const uploadedThumbnail = await uploadOnCloudinary(thumbnail)

    if(!uploadedThumbnail){
      throw new ApiError(400, "Error uploading file on cloudinary")
    }

    updatedFields.thumbnail = {
      url: uploadedThumbnail.url,
      public_id: uploadedThumbnail.public_id
    }

    const deletedThumbnail = await deleteFromCloudinary(video.thumbnail.public_id)

    if(!deletedThumbnail){
      throw new ApiError(400, "Error deleting file from cloudinary")
    }
  }

  if (Object.keys(updatedFields).length === 0) {
    throw new ApiError(400, "No data provided to update")
  }

  const updatedVideo = await Video.findByIdAndUpdate( videoId, 
    {
      $set: updatedFields
    },
    { new: true }
  )

  if (!updatedVideo) {
    throw new ApiError(404, "Video not found")
  }

  return res.status(200).json(new ApiResponse(200, updatedVideo, "Video has been updated succesfully"))
});

const deleteVideo = asyncHandler(async (req, res) => {
  const { videoId } = req.params;
  //TODO: delete video

  if(!videoId){
    throw new ApiError(400, "VideoId not found")
  }

  const video = await Video.findById(videoId);

  if(!video){
    throw new ApiError(404, "Video not found")
  }

  const videoUrl = video?.videoFile.public_id;
  const thumbnailUrl = video?.thumbnail.public_id;

  const videoDeleted = await deleteFromCloudinary( videoUrl, "video")
  const thumbnailDeleted = await deleteFromCloudinary(thumbnailUrl)

  if (
    !videoDeleted ||
    !thumbnailDeleted ||
    videoDeleted.result !== "ok" ||
    thumbnailDeleted.result !== "ok"
  ) {
    throw new ApiError(400, "Error deleting image or video from Cloudinary");
  }
  
  const videotoDelete = await Video.findByIdAndDelete(videoId);

  return res.status(200).json(new ApiResponse(200,videotoDelete,"Video has been deleted succesfully"))

}); 

const togglePublishStatus = asyncHandler(async (req, res) => {
  const { videoId } = req.params;

  if (!videoId) {
    throw new ApiError(400, "VideoId not found");
  }

  const updatedVideo = await Video.findByIdAndUpdate(videoId,
    { 
      $bit: { 
        isPublished: { xor: 1 } 
      } 
    },
    {
      new: true
    }
  )

  if(!updatedVideo){
    throw new ApiError(404, "Video not found")
  }

  res.status(200).json(new ApiResponse( 200, updatedVideo, "Video publish status changed succesfully"))
});

export {
  getAllVideos,
  publishAVideo,
  getVideoById,
  updateVideo,
  deleteVideo,
  togglePublishStatus,
};
