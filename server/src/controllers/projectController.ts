import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import prisma from '../db';

export const getProjects = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const projects = await prisma.project.findMany({
      where: { ownerId: userId },
      include: {
        _count: {
          select: { queues: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return res.json(projects);
  } catch (error) {
    console.error('getProjects error:', error);
    return res.status(500).json({ error: 'Failed to retrieve projects' });
  }
};

export const createProject = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { name, description } = req.body;

    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    if (!name) return res.status(400).json({ error: 'Project name is required' });

    const project = await prisma.project.create({
      data: {
        name,
        description,
        ownerId: userId,
      },
    });

    return res.status(201).json(project);
  } catch (error) {
    console.error('createProject error:', error);
    return res.status(500).json({ error: 'Failed to create project' });
  }
};

export const deleteProject = async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { id } = req.params;

    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    // Verify project ownership
    const project = await prisma.project.findFirst({
      where: { id, ownerId: userId },
    });

    if (!project) {
      return res.status(404).json({ error: 'Project not found or unauthorized' });
    }

    await prisma.project.delete({ where: { id } });
    return res.json({ message: 'Project deleted successfully' });
  } catch (error) {
    console.error('deleteProject error:', error);
    return res.status(500).json({ error: 'Failed to delete project' });
  }
};
